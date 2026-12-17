"""Backend tests using in-memory records and boto3's offline Stubber."""
import importlib.util
import json
import pathlib
import threading
import unittest
import boto3
from boto3.dynamodb.conditions import Attr
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import ClientError
from botocore.stub import ANY, Stubber
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]

spec = importlib.util.spec_from_file_location("warmlink_lambda", ROOT / "backend" / "lambda_function.py")
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


def native(av):
    if "S" in av: return av["S"]
    if "N" in av: return int(av["N"])
    if "BOOL" in av: return av["BOOL"]
    if "NULL" in av: return None
    if "M" in av: return {k: native(v) for k, v in av["M"].items()}
    if "L" in av: return [native(x) for x in av["L"]]
    raise AssertionError(av)


class MemoryTable:
    def __init__(self): self.rows = {}; self.lock = threading.RLock()
    def scan(self, **kwargs):
        with self.lock:
            rows = sorted(self.rows.values(), key=lambda row: row["id"])
            expression = kwargs.get("FilterExpression")
            if expression is not None:
                path, expected = expression.get_expression()["values"]
                rows = [row for row in rows if row.get(path.name) == expected]
            start = kwargs.get("ExclusiveStartKey", {}).get("id")
            if start:
                rows = [row for row in rows if row["id"] > start]
            page = rows[:4]
            result = {"Items": [dict(row) for row in page]}
            if len(rows) > 4: result["LastEvaluatedKey"] = {"id": page[-1]["id"]}
            return result
    def get_item(self, Key, **kwargs):
        with self.lock:
            row = self.rows.get(Key["id"])
            return {"Item": dict(row)} if row else {}
    def put_item(self, Item, ConditionExpression=None):
        with self.lock:
            if Item["id"] in self.rows:
                raise ClientError({"Error": {"Code": "ConditionalCheckFailedException", "Message": "exists"}}, "PutItem")
            self.rows[Item["id"]] = dict(Item)
            return {}


class MemoryClient:
    def __init__(self, table): self.table = table; self.lock = table.lock; self.calls = []
    def transact_write_items(self, TransactItems):
        with self.lock:
            decoded = []
            for action in TransactItems:
                kind, op = next(iter(action.items()))
                item_id = op.get("Key", {}).get("id", {}).get("S")
                if kind == "Put":
                    new_item = {k: native(v) for k, v in op["Item"].items()}
                    item_id = new_item["id"]
                    if item_id in self.table.rows:
                        self._conflict("already exists")
                    decoded.append((kind, item_id, new_item))
                    continue
                row = self.table.rows.get(item_id)
                if not row: self._conflict("missing row")
                values = {k: native(v) for k, v in op["ExpressionAttributeValues"].items()}
                status = row.get("status")
                expected_status = values.get(":available", values.get(":open", values.get(":reserved")))
                if expected_status is not None and status != expected_status: self._conflict("stale entity status")
                if ":expected" in values and row.get("quantity") != values[":expected"]: self._conflict("quantity changed")
                if ":allocated" in values and row.get("allocatedQuantity") != values[":allocated"] and ":expected" not in values: self._conflict("allocation changed")
                if ":surplus" in values and "surplusQuantity = :surplus" in op.get("ConditionExpression", "") and row.get("surplusQuantity") != values[":surplus"]: self._conflict("surplus changed")
                decoded.append((kind, item_id, values))
            # Apply only after all transaction conditions passed.
            for kind, item_id, values in decoded:
                if kind == "Put":
                    self.table.rows[item_id] = values
                else:
                    row = self.table.rows[item_id]
                    if ":delivered" in values: row["status"] = "DELIVERED"
                    elif ":fulfilled" in values: row["status"] = "FULFILLED"
                    elif ":reserved" in values: row["status"] = "RESERVED"
                    if ":allocated" in values and row.get("entityType") in {"DONATION", "REQUEST"}: row["allocatedQuantity"] = values[":allocated"]
                    if ":surplus" in values: row["surplusQuantity"] = values[":surplus"]
                    if ":at" in values: row["deliveredAt"] = values[":at"]
            self.calls.append(TransactItems)
            return {}
    @staticmethod
    def _conflict(message):
        raise ClientError({"Error": {"Code": "TransactionCanceledException", "Message": message}}, "TransactWriteItems")


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.table = MemoryTable()
        self.client = MemoryClient(self.table)
        self.service = backend.WarmLinkService(self.table, self.client, "WarmLink")

    def add_d(self, id, category="Blankets", quantity=10, locality="Chowk", status="AVAILABLE", created="2026-12-01T00:00:00Z"):
        self.table.put_item(Item={"id": id, "entityType": "DONATION", "donor": id, "category": category, "quantity": quantity, "locality": locality, "status": status, "createdAt": created, "allocatedQuantity": 0, "surplusQuantity": 0})
    def add_r(self, id, category="Blankets", quantity=10, locality="Chowk", urgency="MEDIUM", status="OPEN", created="2026-12-01T00:00:00Z"):
        self.table.put_item(Item={"id": id, "entityType": "REQUEST", "ngo": id, "category": category, "quantity": quantity, "locality": locality, "urgency": urgency, "status": status, "createdAt": created})

    def test_matching_category_quantity_and_locality(self):
        self.add_d("d1", "Blankets", 15, "Gomti Nagar")
        self.add_d("d2", "Jackets", 20, "Gomti Nagar")
        self.add_d("d3", "Blankets", 5, "Gomti Nagar")
        self.add_r("r1", "Blankets", 10, "Gomti Nagar")
        matches = self.service.matches()
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["donation"]["id"], "d1")
        self.assertEqual(matches[0]["surplusQuantity"], 5)
        self.assertIn("Same locality", matches[0]["explanations"])

    def test_category_incompatibility_and_insufficient_quantity(self):
        self.add_d("d1", "Gloves", 40)
        self.add_d("d2", "Blankets", 3)
        self.add_r("r1", "Blankets", 4)
        self.assertEqual(self.service.matches(), [])

    def test_urgency_precedes_locality(self):
        self.add_d("d1", locality="Aliganj")
        self.add_d("d2", locality="Gomti Nagar")
        self.add_r("r-low", urgency="LOW", locality="Aliganj")
        self.add_r("r-high", urgency="HIGH", locality="Gomti Nagar")
        matches = self.service.matches()
        self.assertEqual(matches[0]["request"]["id"], "r-high")

    def test_same_locality_precedes_lower_surplus(self):
        self.add_d("d-away", quantity=10, locality="Aliganj")
        self.add_d("d-near", quantity=20, locality="Gomti Nagar")
        self.add_r("r1", quantity=10, locality="Gomti Nagar")
        self.assertEqual(self.service.matches()[0]["donation"]["id"], "d-near")

    def test_oldest_request_and_ids_are_deterministic_tie_breakers(self):
        self.add_d("d-a", quantity=10)
        self.add_d("d-b", quantity=10)
        self.add_r("r-new", quantity=10, created="2026-12-03T00:00:00Z")
        self.add_r("r-old", quantity=10, created="2026-12-01T00:00:00Z")
        result = self.service.matches()
        self.assertEqual(result[0]["request"]["id"], "r-old")
        self.assertEqual(result[0]["donation"]["id"], "d-a")

    def test_scan_pagination_and_test001_exclusion(self):
        for i in range(10): self.add_d(f"d{i}")
        self.table.put_item(Item={"id": "TEST001", "entityType": "DONATION", "status": "AVAILABLE", "quantity": 900})
        self.assertEqual(len(self.service.scan_entities("DONATION")), 10)

    def test_reservation_is_atomic_and_records_surplus(self):
        self.add_d("d1", quantity=30)
        self.add_r("r1", quantity=25)
        delivery = self.service.reserve("d1", "r1")
        self.assertEqual((delivery["allocatedQuantity"], delivery["surplusQuantity"]), (25, 5))
        self.assertEqual(self.table.rows["d1"]["status"], "RESERVED")
        self.assertEqual(self.table.rows["r1"]["status"], "RESERVED")
        self.assertEqual(len(self.client.calls[-1]), 3)
        tx = self.client.calls[-1]
        self.assertEqual(tx[0]["Update"]["Key"], {"id": {"S": "d1"}})
        self.assertEqual(tx[0]["Update"]["ExpressionAttributeValues"][":allocated"], {"N": "25"})
        self.assertEqual(tx[2]["Put"]["Item"]["entityType"], {"S": "DELIVERY"})
        self.assertEqual(tx[2]["Put"]["Item"]["surplusQuantity"], {"N": "5"})

    def test_duplicate_reservation_conflicts(self):
        self.add_d("d1")
        self.add_r("r1")
        self.service.reserve("d1", "r1")
        with self.assertRaises(backend.APIError) as err: self.service.reserve("d1", "r1")
        self.assertEqual(err.exception.status, 409)

    def test_two_concurrent_reservations_only_one_succeeds(self):
        self.add_d("d1")
        self.add_r("r1")
        def attempt():
            try: self.service.reserve("d1", "r1"); return "ok"
            except backend.APIError as exc: return exc.status
        with ThreadPoolExecutor(max_workers=2) as pool: results = list(pool.map(lambda _: attempt(), range(2)))
        self.assertCountEqual(results, ["ok", 409])

    def test_duplicate_delivery_confirmation_conflicts(self):
        self.add_d("d1", quantity=15)
        self.add_r("r1", quantity=10)
        delivery = self.service.reserve("d1", "r1")
        done = self.service.deliver(delivery["id"])
        self.assertEqual(done["status"], "DELIVERED")
        self.assertEqual(self.table.rows["d1"]["status"], "DELIVERED")
        self.assertEqual(self.table.rows["r1"]["status"], "FULFILLED")
        self.assertTrue(done["deliveredAt"].endswith("Z"))
        with self.assertRaises(backend.APIError) as err: self.service.deliver(delivery["id"])
        self.assertEqual(err.exception.status, 409)

    def test_invalid_inputs(self):
        for qty in (True, 0, -1, 10001, 1.5, "2"):
            with self.subTest(quantity=qty), self.assertRaises(backend.APIError):
                self.service.add_donation({"donor": "A", "category": "Blankets", "quantity": qty, "locality": "Chowk"})
        with self.assertRaises(backend.APIError): self.service.add_donation({"donor": "A", "category": "Tents", "quantity": 2, "locality": "Chowk"})
        with self.assertRaises(backend.APIError): self.service.add_request({"ngo": "A", "category": "Blankets", "quantity": 2, "locality": "Nowhere", "urgency": "HIGH"})
        with self.assertRaises(backend.APIError): self.service.add_request({"ngo": "A", "category": "Blankets", "quantity": 2, "locality": "Chowk", "urgency": "URGENT"})
        with self.assertRaises(backend.APIError): self.service.add_donation({"donor": "  ", "category": "Blankets", "quantity": 2, "locality": "Chowk"})

    def test_dashboard_stats_do_not_count_surplus_as_delivered(self):
        self.add_d("d1", quantity=30)
        self.add_r("r1", quantity=25)
        # One unmatched request remains outstanding after the delivery below.
        self.add_r("r2", category="Socks", quantity=5)
        delivery = self.service.reserve("d1", "r1")
        done = self.service.deliver(delivery["id"])
        self.assertEqual(done["allocatedQuantity"], 25)
        dashboard = self.service.dashboard()
        self.assertEqual(dashboard["stats"]["deliveredUnits"], 25)
        self.assertEqual(dashboard["stats"]["unallocatedSurplusUnits"], 5)
        self.assertEqual(dashboard["stats"]["outstandingRequestedUnits"], 5)
        self.assertEqual(len(dashboard["categoryBreakdown"]), 5)
        self.assertIsInstance(dashboard["recentActivities"], list)

    def test_seed_is_idempotent_and_reserved_entities_are_linked(self):
        first = self.service.seed_demo()
        self.assertEqual(first["inserted"], 21)
        d7 = next(d for d in self.service.scan_entities("DONATION") if d["donor"] == "Anonymous donor")
        self.assertEqual(d7["status"], "RESERVED")
        delivery = next(x for x in self.service.scan_entities("DELIVERY") if x["donationId"] == d7["id"])
        self.assertEqual(delivery["status"], "RESERVED")
        request = self.service.entity("REQUEST", delivery["requestId"])
        self.assertEqual(request["status"], "RESERVED")
        for donation in self.service.scan_entities("DONATION"):
            if donation["status"] not in {"RESERVED", "DELIVERED"}:
                continue
            linked = next(x for x in self.service.scan_entities("DELIVERY") if x["donationId"] == donation["id"])
            linked_request = self.service.entity("REQUEST", linked["requestId"])
            expected = ("RESERVED", "RESERVED") if donation["status"] == "RESERVED" else ("DELIVERED", "FULFILLED")
            self.assertEqual((linked["status"], linked_request["status"]), expected)
        stats = self.service.dashboard()["stats"]
        self.assertEqual(stats["reservedUnits"], 10)
        self.assertEqual(stats["deliveredUnits"], 17)
        self.table.rows[d7["id"]]["quantity"] = 11  # Existing user change is not replaced by a reseed.
        second = self.service.seed_demo()
        self.assertEqual(second["inserted"], 0)
        self.assertEqual(self.table.rows[d7["id"]]["quantity"], 11)
        self.assertEqual(len(self.service.scan_entities("DONATION")), 10)
        self.assertEqual(len(self.service.scan_entities("REQUEST")), 8)

    def test_decimal_json_serialization(self):
        payload = backend.json_safe({"x": __import__("decimal").Decimal("2"), "y": __import__("decimal").Decimal("2.5")})
        self.assertEqual(payload, {"x": 2, "y": 2.5})

    def test_transaction_cancellation_logs_safe_per_item_diagnostics(self):
        error = ClientError({
            "Error": {"Code": "TransactionCanceledException", "Message": "canceled"},
            "CancellationReasons": [
                {"Code": "ValidationError", "Message": 'Bad value "private donor" x-demo-key=secret-value'},
                {"Code": "None"},
                {"Code": "ConditionalCheckFailed", "Message": None},
            ],
        }, "TransactWriteItems")
        with self.assertLogs(backend.LOG, level="ERROR") as captured:
            backend.log_transaction_cancellation(error, "seed_demo")
        output = "\n".join(captured.output)
        self.assertIn("item_index=0 code=ValidationError", output)
        self.assertIn("item_index=2 code=ConditionalCheckFailed", output)
        self.assertNotIn("private donor", output)
        self.assertNotIn("secret-value", output)
        no_structured_reasons = ClientError({"Error": {"Code": "TransactionCanceledException", "Message": "Transaction canceled; cancellation reasons: [ValidationError, None, ConditionalCheckFailed]"}}, "TransactWriteItems")
        with self.assertLogs(backend.LOG, level="ERROR") as fallback_logs:
            backend.log_transaction_cancellation(no_structured_reasons, "seed_demo")
        fallback_output = "\n".join(fallback_logs.output)
        self.assertIn("item_index=0 code=ValidationError", fallback_output)
        self.assertIn("item_index=2 code=ConditionalCheckFailed", fallback_output)


    def test_handler_authentication_malformed_body_and_unknown_action(self):
        base_event = {"requestContext": {"http": {"method": "POST"}}, "headers": {"X-Demo-Key": "secret"}}
        malformed_context = backend.lambda_handler({"requestContext": {"http": []}}, None)
        self.assertEqual(malformed_context["statusCode"], 400)
        malformed_headers = backend.lambda_handler({"headers": []}, None)
        self.assertEqual(malformed_headers["statusCode"], 400)
        with patch.dict("os.environ", {"DEMO_KEY": "secret", "TABLE_NAME": "WarmLink"}, clear=False):
            missing = backend.lambda_handler({**base_event, "headers": {}}, None)
            self.assertEqual(missing["statusCode"], 401)
            bad = backend.lambda_handler({**base_event, "headers": {"x-demo-key": "wrong"}}, None)
            self.assertEqual(bad["statusCode"], 401)
            unicode_key = backend.lambda_handler({**base_event, "headers": {"x-demo-key": "clé"}}, None)
            self.assertEqual(unicode_key["statusCode"], 401)
            malformed = backend.lambda_handler({**base_event, "body": "{"}, None)
            self.assertEqual(malformed["statusCode"], 400)
            with patch.object(backend, "get_service", return_value=self.service):
                unknown = backend.lambda_handler({**base_event, "body": json.dumps({"action": "nope"})}, None)
                self.assertEqual(unknown["statusCode"], 400)
                created = backend.lambda_handler({**base_event, "body": json.dumps({"action": "add_donation", "donor": "Test", "category": "Blankets", "quantity": 2, "locality": "Chowk"})}, None)
                self.assertEqual(created["statusCode"], 201)
                self.assertEqual(json.loads(created["body"])["donation"]["entityType"], "DONATION")
            internal = ClientError({"Error": {"Code": "ValidationException", "Message": "x-demo-key=private-value"}}, "TransactWriteItems")
            with patch.object(backend, "get_service", side_effect=internal), self.assertLogs(backend.LOG, level="ERROR") as captured:
                failed = backend.lambda_handler({**base_event, "body": json.dumps({"action": "dashboard"})}, None)
            self.assertEqual(failed["statusCode"], 500)
            self.assertNotIn("private-value", failed["body"])
            self.assertNotIn("private-value", "\n".join(captured.output))

class RealBoto3TransactionTests(unittest.TestCase):
    """Validate low-level transaction parameters with botocore Stubber, never AWS."""
    def setUp(self):
        session = boto3.session.Session(
            aws_access_key_id="stub-access-key",
            aws_secret_access_key="stub-secret-key",
            region_name="us-east-1",
        )
        self.client = session.client("dynamodb")
        self.stubber = Stubber(self.client)
        self.calls = []
        self.client.meta.events.register(
            "before-parameter-build.dynamodb.TransactWriteItems",
            lambda params, model, **kwargs: self.calls.append(params.copy()),
        )
        self.stubber.activate()

    def tearDown(self):
        self.stubber.deactivate()
        self.client.close()

    def test_seed_reserve_deliver_and_nested_avs_are_sdk_valid(self):
        for _ in range(4):
            self.stubber.add_response(
                "transact_write_items", {}, expected_params={"TransactItems": ANY}
            )

        seeded = backend.WarmLinkService(MemoryTable(), self.client, "WarmLink")
        self.assertEqual(seeded.seed_demo()["inserted"], 21)

        donation = {"id": "DONATION#one", "entityType": "DONATION", "donor": "Demo donor", "category": "Blankets", "quantity": 30, "locality": "Chowk", "status": "AVAILABLE", "allocatedQuantity": 0, "surplusQuantity": 0}
        request = {"id": "REQUEST#one", "entityType": "REQUEST", "ngo": "Demo NGO", "category": "Blankets", "quantity": 25, "locality": "Chowk", "urgency": "HIGH", "status": "OPEN"}
        reserve_table = MemoryTable()
        reserve_table.put_item(Item=donation)
        reserve_table.put_item(Item=request)
        reserve_service = backend.WarmLinkService(reserve_table, self.client, "WarmLink")
        delivery = reserve_service.reserve(donation["id"], request["id"])

        deliver_table = MemoryTable()
        donation.update({"status": "RESERVED", "allocatedQuantity": 25, "surplusQuantity": 5})
        request.update({"status": "RESERVED", "allocatedQuantity": 25})
        delivery_record = {**delivery, "entityType": "DELIVERY"}
        for record in (donation, request, delivery_record):
            deliver_table.put_item(Item=record)
        deliver_service = backend.WarmLinkService(deliver_table, self.client, "WarmLink")
        deliver_service.deliver(delivery["id"])

        nested = {"id": "DONATION#nested", "metadata": {"labels": ["winter", {"region": "Lucknow"}], "active": True}}
        nested_av = backend.item_av(nested)
        self.assertEqual(nested_av, {key: TypeSerializer().serialize(value) for key, value in nested.items()})
        self.client.transact_write_items(TransactItems=[{"Put": {"TableName": "WarmLink", "Item": nested_av}}])
        self.stubber.assert_no_pending_responses()

        seed_tx, reserve_tx, deliver_tx, nested_tx = [call["TransactItems"] for call in self.calls]
        self.assertEqual(len(seed_tx), 21)
        self.assertEqual({next(iter(op)) for op in seed_tx}, {"Put"})
        seed_ids = []
        for action in seed_tx:
            item = action["Put"]["Item"]
            self.assertEqual(set(item["id"]), {"S"})
            self.assertEqual(set(item["entityType"]), {"S"})
            seed_ids.append(item["id"]["S"])
        self.assertEqual(len(set(seed_ids)), 21)
        self.assertEqual([next(iter(op)) for op in reserve_tx], ["Update", "Update", "Put"])
        self.assertEqual(reserve_tx[0]["Update"]["Key"]["id"], {"S": donation["id"]})
        self.assertEqual(reserve_tx[0]["Update"]["ExpressionAttributeValues"][":expected"], {"N": "30"})
        self.assertEqual([next(iter(op)) for op in deliver_tx], ["Update", "Update", "Update"])
        self.assertEqual(deliver_tx[2]["Update"]["Key"]["id"], {"S": delivery["id"]})
        self.assertEqual(nested_tx[0]["Put"]["Item"]["metadata"]["M"]["labels"]["L"][1]["M"]["region"], {"S": "Lucknow"})




if __name__ == "__main__":
    unittest.main(verbosity=2)
