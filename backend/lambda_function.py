"""WarmLink Lambda Function URL backend (Python 3.12, boto3 only)."""
from __future__ import annotations

import base64
import datetime as dt
import decimal
import hmac
import json
import logging
import os
import re
import uuid
from typing import Any

import boto3
from boto3.dynamodb.conditions import Attr
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import ClientError

LOG = logging.getLogger()
LOG.setLevel(logging.INFO)
CATEGORIES = {"Blankets", "Jackets", "Sweaters", "Gloves", "Socks"}
LOCALITIES = {"Gomti Nagar", "Aliganj", "Hazratganj", "Indira Nagar", "Alambagh", "Chowk"}
URGENCIES = {"HIGH", "MEDIUM", "LOW"}
TEST_RECORD_ID = "TEST001"


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id(prefix: str) -> str:
    return f"{prefix}#{uuid.uuid4()}"


def json_safe(value: Any) -> Any:
    if isinstance(value, decimal.Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [json_safe(v) for v in value]
    return value


_DDB_SERIALIZER = TypeSerializer()


def av(value: Any) -> dict[str, Any]:
    """Serialize one native Python value once for the low-level DynamoDB client."""
    return _DDB_SERIALIZER.serialize(value)


def item_av(item: dict[str, Any]) -> dict[str, Any]:
    return {key: av(value) for key, value in item.items()}


def expression_values(values: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {name: av(value) for name, value in values.items()}


def sanitize_validation_message(message: Any) -> str:
    if not isinstance(message, str) or not message:
        return "No validation message supplied"
    message = re.sub(r"(['\"]).*?\1", "[value]", message)
    message = re.sub(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", "[redacted]", message)
    message = re.sub(r"(?i)(x-demo-key|authorization|api[_-]?key|secret|token|password|credential)\s*[:=]\s*\S+", r"\1=[redacted]", message)
    message = re.sub(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "[redacted]", message)
    message = re.sub(r"(?<!\d)(?:\+91[ -]?)?[6-9]\d{9}(?!\d)", "[redacted]", message)
    message = re.sub(r"\b[A-Fa-f0-9]{32,}\b", "[redacted]", message)
    message = re.sub(r"[\r\n\t]+", " ", message)
    return " ".join(message.split())[:240]


def log_transaction_cancellation(exc: ClientError, operation: str) -> None:
    reasons = exc.response.get("CancellationReasons", [])
    if not reasons:
        # Some botocore responses expose the ordered codes only in Error.Message.
        error_message = exc.response.get("Error", {}).get("Message", "")
        if "cancellation reason" in error_message.lower():
            match = re.search(r"\[([A-Za-z][A-Za-z0-9]*(?:\s*,\s*[A-Za-z][A-Za-z0-9]*)*)\]", error_message)
            if match:
                reasons = [{"Code": code.strip()} for code in match.group(1).split(",")]
    failures = [(index, reason) for index, reason in enumerate(reasons) if reason.get("Code") not in {None, "None"}]
    if not failures:
        code = exc.response.get("Error", {}).get("Code", "unknown")
        LOG.error("DynamoDB transaction canceled operation=%s code=%s; no per-item cancellation reasons returned", operation, code)
        return
    for index, reason in failures:
        code = reason.get("Code", "unknown")
        message = sanitize_validation_message(reason.get("Message"))
        LOG.error("DynamoDB transaction canceled operation=%s item_index=%d code=%s validation=%s", operation, index, code, message)


def response(status: int, payload: dict[str, Any]) -> dict[str, Any]:
    return {"statusCode": status, "headers": {"content-type": "application/json"}, "body": json.dumps(json_safe(payload), separators=(",", ":"))}


class APIError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        self.message = message
        super().__init__(message)


class WarmLinkService:
    """Thin service over the configured DynamoDB table and its low-level client."""
    def __init__(self, table: Any, client: Any, table_name: str):
        self.table = table
        self.client = client
        self.table_name = table_name

    def scan_entities(self, entity: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        params: dict[str, Any] = {"FilterExpression": Attr("entityType").eq(entity)}
        while True:
            page = self.table.scan(**params)
            rows.extend(item for item in page.get("Items", []) if item.get("id") != TEST_RECORD_ID)
            key = page.get("LastEvaluatedKey")
            if not key:
                break
            params["ExclusiveStartKey"] = key
        return rows

    def entity(self, entity_type: str, record_id: str) -> dict[str, Any] | None:
        if record_id == TEST_RECORD_ID:
            return None
        item = self.table.get_item(Key={"id": record_id}, ConsistentRead=True).get("Item")
        if item and item.get("entityType") == entity_type:
            return item
        return None

    def create(self, item: dict[str, Any]) -> None:
        self.table.put_item(Item=item, ConditionExpression="attribute_not_exists(id)")

    def add_donation(self, data: dict[str, Any]) -> dict[str, Any]:
        donor = required_text(data, "donor", 80)
        category = category_field(data)
        quantity = quantity_field(data)
        locality = locality_field(data)
        item = {"id": new_id("DONATION"), "entityType": "DONATION", "donor": donor, "category": category, "quantity": quantity, "allocatedQuantity": 0, "surplusQuantity": 0, "locality": locality, "status": "AVAILABLE", "createdAt": utc_now()}
        self.create(item)
        return item

    def add_request(self, data: dict[str, Any]) -> dict[str, Any]:
        ngo = required_text(data, "ngo", 100)
        category = category_field(data)
        quantity = quantity_field(data)
        locality = locality_field(data)
        urgency = data.get("urgency")
        if not isinstance(urgency, str) or urgency not in URGENCIES:
            raise APIError(400, "urgency must be HIGH, MEDIUM or LOW")
        item = {"id": new_id("REQUEST"), "entityType": "REQUEST", "ngo": ngo, "category": category, "quantity": quantity, "locality": locality, "urgency": urgency, "status": "OPEN", "createdAt": utc_now()}
        self.create(item)
        return item

    def matches(self) -> list[dict[str, Any]]:
        donations = [d for d in self.scan_entities("DONATION") if d.get("status") == "AVAILABLE"]
        requests = [r for r in self.scan_entities("REQUEST") if r.get("status") == "OPEN"]
        candidates = []
        for request in requests:
            for donation in donations:
                if donation.get("category") != request.get("category"):
                    continue
                if int(donation.get("quantity", 0)) < int(request.get("quantity", 0)):
                    continue
                surplus = int(donation["quantity"]) - int(request["quantity"])
                candidates.append((
                    -{"HIGH": 3, "MEDIUM": 2, "LOW": 1}.get(request.get("urgency"), 0),
                    0 if donation.get("locality") == request.get("locality") else 1,
                    surplus,
                    request.get("createdAt", ""),
                    request.get("id", ""), donation.get("id", ""), donation, request, surplus,
                ))
        candidates.sort(key=lambda c: c[:6])
        used_donations: set[str] = set()
        used_requests: set[str] = set()
        result = []
        for candidate in candidates:
            donation, request, surplus = candidate[6], candidate[7], candidate[8]
            if donation["id"] in used_donations or request["id"] in used_requests:
                continue
            used_donations.add(donation["id"])
            used_requests.add(request["id"])
            reasons = [f"Exact category match: {donation['category']}"]
            reasons.append("Same locality" if donation.get("locality") == request.get("locality") else f"Pickup in {donation.get('locality')}; destination in {request.get('locality')}")
            if request.get("urgency") == "HIGH":
                reasons.append("High urgency")
            reasons.append("Exact quantity" if surplus == 0 else f"{surplus} surplus units")
            result.append({"donation": donation, "request": request, "allocatedQuantity": int(request["quantity"]), "surplusQuantity": surplus, "explanations": reasons})
        return result

    def reserve(self, donation_id: str, request_id: str) -> dict[str, Any]:
        donation = self.entity("DONATION", donation_id)
        request = self.entity("REQUEST", request_id)
        if not donation or not request:
            raise APIError(404, "Donation or request was not found")
        if donation.get("status") != "AVAILABLE" or request.get("status") != "OPEN":
            raise APIError(409, "Donation or request is no longer available")
        if donation.get("category") != request.get("category"):
            raise APIError(409, "Donation category does not match the request")
        dq, rq = int(donation.get("quantity", 0)), int(request.get("quantity", 0))
        if dq < rq:
            raise APIError(409, "Donation quantity is insufficient for this request")
        timestamp = utc_now()
        allocated, surplus = rq, dq - rq
        delivery = {"id": new_id("DELIVERY"), "entityType": "DELIVERY", "donationId": donation_id, "requestId": request_id, "donor": donation["donor"], "ngo": request["ngo"], "category": donation["category"], "quantity": allocated, "allocatedQuantity": allocated, "surplusQuantity": surplus, "pickupLocality": donation["locality"], "destinationLocality": request["locality"], "reservedAt": timestamp, "status": "RESERVED"}
        try:
            self.client.transact_write_items(TransactItems=[
                {"Update": {
                    "TableName": self.table_name,
                    "Key": {"id": av(donation_id)},
                    "UpdateExpression": "SET #status = :reserved, #allocated = :allocated, #surplus = :surplus",
                    "ConditionExpression": "#status = :available AND #quantity = :expected AND #category = :category",
                    "ExpressionAttributeNames": {
                        "#status": "status", "#allocated": "allocatedQuantity",
                        "#surplus": "surplusQuantity", "#quantity": "quantity", "#category": "category",
                    },
                    "ExpressionAttributeValues": expression_values({
                        ":reserved": "RESERVED", ":available": "AVAILABLE", ":expected": dq,
                        ":category": donation["category"], ":allocated": allocated, ":surplus": surplus,
                    }),
                }},
                {"Update": {
                    "TableName": self.table_name,
                    "Key": {"id": av(request_id)},
                    "UpdateExpression": "SET #status = :reserved, #allocated = :allocated",
                    "ConditionExpression": "#status = :open AND #quantity = :expected AND #category = :category",
                    "ExpressionAttributeNames": {
                        "#status": "status", "#allocated": "allocatedQuantity",
                        "#quantity": "quantity", "#category": "category",
                    },
                    "ExpressionAttributeValues": expression_values({
                        ":reserved": "RESERVED", ":open": "OPEN", ":expected": rq,
                        ":category": request["category"], ":allocated": allocated,
                    }),
                }},
                {"Put": {"TableName": self.table_name, "Item": item_av(delivery), "ConditionExpression": "attribute_not_exists(#id)", "ExpressionAttributeNames": {"#id": "id"}}},
            ])
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
                log_transaction_cancellation(exc, "reserve")
            if exc.response.get("Error", {}).get("Code") in {"TransactionCanceledException", "ConditionalCheckFailedException"}:
                raise APIError(409, "Donation or request was reserved by another action") from exc
            raise
        return delivery

    def deliver(self, delivery_id: str) -> dict[str, Any]:
        delivery = self.entity("DELIVERY", delivery_id)
        if not delivery:
            raise APIError(404, "Delivery was not found")
        if delivery.get("status") != "RESERVED":
            raise APIError(409, "Delivery is already completed or unavailable")
        donation = self.entity("DONATION", delivery["donationId"])
        request = self.entity("REQUEST", delivery["requestId"])
        if not donation or not request:
            raise APIError(409, "Delivery is missing its donation or request")
        delivered_at = utc_now()
        try:
            self.client.transact_write_items(TransactItems=[
                {"Update": {
                    "TableName": self.table_name,
                    "Key": {"id": av(delivery["donationId"])},
                    "UpdateExpression": "SET #status = :delivered",
                    "ConditionExpression": "#status = :reserved AND #allocated = :allocated AND #surplus = :surplus",
                    "ExpressionAttributeNames": {
                        "#status": "status", "#allocated": "allocatedQuantity", "#surplus": "surplusQuantity",
                    },
                    "ExpressionAttributeValues": expression_values({
                        ":delivered": "DELIVERED", ":reserved": "RESERVED",
                        ":allocated": int(delivery["allocatedQuantity"]),
                        ":surplus": int(delivery["surplusQuantity"]),
                    }),
                }},
                {"Update": {
                    "TableName": self.table_name,
                    "Key": {"id": av(delivery["requestId"])},
                    "UpdateExpression": "SET #status = :fulfilled",
                    "ConditionExpression": "#status = :reserved AND #allocated = :allocated",
                    "ExpressionAttributeNames": {"#status": "status", "#allocated": "allocatedQuantity"},
                    "ExpressionAttributeValues": expression_values({
                        ":fulfilled": "FULFILLED", ":reserved": "RESERVED",
                        ":allocated": int(delivery["allocatedQuantity"]),
                    }),
                }},
                {"Update": {
                    "TableName": self.table_name,
                    "Key": {"id": av(delivery_id)},
                    "UpdateExpression": "SET #status = :delivered, #deliveredAt = :at",
                    "ConditionExpression": "#status = :reserved AND #allocated = :allocated",
                    "ExpressionAttributeNames": {
                        "#status": "status", "#deliveredAt": "deliveredAt", "#allocated": "allocatedQuantity",
                    },
                    "ExpressionAttributeValues": expression_values({
                        ":delivered": "DELIVERED", ":reserved": "RESERVED",
                        ":allocated": int(delivery["allocatedQuantity"]), ":at": delivered_at,
                    }),
                }},
            ])
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
                log_transaction_cancellation(exc, "deliver")
            if exc.response.get("Error", {}).get("Code") in {"TransactionCanceledException", "ConditionalCheckFailedException"}:
                raise APIError(409, "Delivery was completed by another action") from exc
            raise
        delivery.update({"status": "DELIVERED", "deliveredAt": delivered_at})
        return delivery

    def dashboard(self) -> dict[str, Any]:
        donations = self.scan_entities("DONATION")
        requests = self.scan_entities("REQUEST")
        deliveries = self.scan_entities("DELIVERY")
        available = sum(int(d.get("quantity", 0)) for d in donations if d.get("status") == "AVAILABLE")
        outstanding = sum(int(r.get("quantity", 0)) for r in requests if r.get("status") == "OPEN")
        reserved = sum(int(x.get("allocatedQuantity", x.get("quantity", 0))) for x in deliveries if x.get("status") == "RESERVED")
        delivered = sum(int(x.get("allocatedQuantity", x.get("quantity", 0))) for x in deliveries if x.get("status") == "DELIVERED")
        surplus = sum(int(d.get("surplusQuantity", 0)) for d in donations if d.get("status") in {"RESERVED", "DELIVERED"})
        breakdown = []
        for category in sorted(CATEGORIES):
            donated = sum(int(d.get("quantity", 0)) for d in donations if d.get("category") == category)
            demanded = sum(int(r.get("quantity", 0)) for r in requests if r.get("category") == category and r.get("status") in {"OPEN", "RESERVED"})
            breakdown.append({"category": category, "donatedUnits": donated, "requestedUnits": demanded})
        events = []
        for d in donations:
            events.append({"id": f"activity:{d['id']}", "text": f"{d.get('quantity')} {d.get('category', '').lower()} donated by {d.get('donor')}", "at": d.get("createdAt", "")})
        for r in requests:
            events.append({"id": f"activity:{r['id']}", "text": f"{r.get('ngo')} requested {r.get('quantity')} {r.get('category', '').lower()}", "at": r.get("createdAt", "")})
        for x in deliveries:
            events.append({"id": f"activity:{x['id']}", "text": f"Delivery to {x.get('ngo')} {('marked complete' if x.get('status') == 'DELIVERED' else 'reserved')}", "at": x.get("deliveredAt") or x.get("reservedAt", "")})
        events.sort(key=lambda x: (x.get("at", ""), x["id"]), reverse=True)
        urgent = sorted((r for r in requests if r.get("status") == "OPEN" and r.get("urgency") == "HIGH"), key=lambda r: (r.get("createdAt", ""), r.get("id", "")))
        return {"stats": {"availableDonationUnits": available, "outstandingRequestedUnits": outstanding, "reservedUnits": reserved, "deliveredUnits": delivered, "unallocatedSurplusUnits": surplus}, "categoryBreakdown": breakdown, "recentActivities": events[:10], "urgentRequirements": urgent[:10]}

    def seed_demo(self) -> dict[str, Any]:
        base = dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc)
        # Deterministic, fictional Lucknow records. Existing records are never overwritten.
        ds = [
            ("d1", "Asha Verma", "Blankets", 24, "Gomti Nagar", "AVAILABLE", 8), ("d2", "Rahul Mehta", "Jackets", 12, "Aliganj", "AVAILABLE", 7),
            ("d3", "Nisha Kapoor", "Sweaters", 18, "Hazratganj", "AVAILABLE", 6), ("d4", "Green Steps Collective", "Blankets", 15, "Indira Nagar", "AVAILABLE", 5),
            ("d5", "Kabir Singh", "Gloves", 30, "Alambagh", "AVAILABLE", 4), ("d6", "Meera Joshi", "Socks", 40, "Chowk", "AVAILABLE", 3),
            ("d7", "Anonymous donor", "Jackets", 10, "Gomti Nagar", "RESERVED", 2), ("d8", "Sana Ali", "Blankets", 8, "Chowk", "DELIVERED", 10),
            ("d9", "Aditya Rao", "Sweaters", 9, "Indira Nagar", "DELIVERED", 9), ("d10", "Ritu Sharma", "Socks", 14, "Hazratganj", "AVAILABLE", 1),
        ]
        rs = [
            ("r1", "Sahara Community Shelter", "Blankets", 20, "Gomti Nagar", "HIGH", "OPEN", 7), ("r2", "Nayi Disha NGO", "Jackets", 10, "Aliganj", "HIGH", "RESERVED", 6),
            ("r3", "Umeed Foundation", "Sweaters", 9, "Indira Nagar", "MEDIUM", "FULFILLED", 5), ("r4", "City Night Shelter", "Blankets", 8, "Chowk", "HIGH", "FULFILLED", 4),
            ("r5", "Apna Ghar Trust", "Gloves", 25, "Alambagh", "MEDIUM", "OPEN", 3), ("r6", "Seva Children’s Home", "Socks", 35, "Chowk", "LOW", "OPEN", 2),
            ("r7", "Roshan Raat Initiative", "Jackets", 14, "Chowk", "HIGH", "OPEN", 1), ("r8", "Aasra Women’s Shelter", "Blankets", 30, "Alambagh", "MEDIUM", "OPEN", 0),
        ]
        def stamp(days_ago: int) -> str:
            return (base + dt.timedelta(days=15-days_ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        def demo_id(kind: str, short: str) -> str:
            fixed = uuid.uuid5(uuid.NAMESPACE_URL, f"https://warmlink.demo/{kind}/{short}")
            return f"{kind}#{fixed}"
        items: list[dict[str, Any]] = []
        for short, donor, category, quantity, locality, status, age in ds:
            allocated = 10 if short == "d7" else (8 if short == "d8" else (9 if short == "d9" else 0))
            items.append({"id": demo_id("DONATION", short), "entityType": "DONATION", "donor": donor, "category": category, "quantity": quantity, "allocatedQuantity": allocated, "surplusQuantity": quantity - allocated if status in {"RESERVED", "DELIVERED"} else 0, "locality": locality, "status": status, "createdAt": stamp(age), "demoRecord": True})
        for short, ngo, category, quantity, locality, urgency, status, age in rs:
            item = {"id": demo_id("REQUEST", short), "entityType": "REQUEST", "ngo": ngo, "category": category, "quantity": quantity, "locality": locality, "urgency": urgency, "status": status, "createdAt": stamp(age), "demoRecord": True}
            if status in {"RESERVED", "FULFILLED"}: item["allocatedQuantity"] = quantity
            items.append(item)
        deliveries = [
            ("x-active", "d7", "r2", "Anonymous donor", "Nayi Disha NGO", "Jackets", 10, "Gomti Nagar", "Aliganj", "RESERVED", 2),
            ("x-blankets", "d8", "r4", "Sana Ali", "City Night Shelter", "Blankets", 8, "Chowk", "Chowk", "DELIVERED", 10),
            ("x-sweaters", "d9", "r3", "Aditya Rao", "Umeed Foundation", "Sweaters", 9, "Indira Nagar", "Indira Nagar", "DELIVERED", 9),
        ]
        for short, did, rid, donor, ngo, category, quantity, pickup, destination, status, age in deliveries:
            record = {"id": demo_id("DELIVERY", short), "entityType": "DELIVERY", "donationId": demo_id("DONATION", did), "requestId": demo_id("REQUEST", rid), "donor": donor, "ngo": ngo, "category": category, "quantity": quantity, "allocatedQuantity": quantity, "surplusQuantity": 0, "pickupLocality": pickup, "destinationLocality": destination, "reservedAt": stamp(age), "status": status, "demoRecord": True}
            if status == "DELIVERED": record["deliveredAt"] = stamp(max(0, age - 1))
            items.append(record)
        existing_ids = {item["id"] for item in items if self.entity(item["entityType"], item["id"])}
        missing = [item for item in items if item["id"] not in existing_ids]
        inserted = 0
        if missing:
            try:
                self.client.transact_write_items(TransactItems=[
                    {"Put": {"TableName": self.table_name, "Item": item_av(item), "ConditionExpression": "attribute_not_exists(#id)", "ExpressionAttributeNames": {"#id": "id"}}}
                    for item in missing
                ])
                inserted = len(missing)
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
                    log_transaction_cancellation(exc, "seed_demo")
                if exc.response.get("Error", {}).get("Code") != "TransactionCanceledException":
                    raise
                # A concurrent seed may have inserted these deterministic IDs first.
                now_present = sum(bool(self.entity(item["entityType"], item["id"])) for item in missing)
                if now_present != len(missing):
                    raise
        return {"inserted": inserted, "recordsPresentOrAdded": len(items), "message": "Demo records seeded idempotently; existing records were left unchanged."}


def required_text(data: dict[str, Any], key: str, max_length: int) -> str:
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > max_length:
        raise APIError(400, f"{key} must be a non-empty string of at most {max_length} characters")
    return value.strip()


def category_field(data: dict[str, Any]) -> str:
    value = data.get("category")
    if not isinstance(value, str) or value not in CATEGORIES:
        raise APIError(400, "category must be one of Blankets, Jackets, Sweaters, Gloves or Socks")
    return value


def quantity_field(data: dict[str, Any]) -> int:
    value = data.get("quantity")
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 10000:
        raise APIError(400, "quantity must be an integer between 1 and 10000")
    return value


def locality_field(data: dict[str, Any]) -> str:
    value = data.get("locality")
    if not isinstance(value, str) or value not in LOCALITIES:
        raise APIError(400, "locality must be a supported Lucknow locality")
    return value


def parse_body(event: dict[str, Any]) -> dict[str, Any]:
    if isinstance(event.get("body"), dict):
        return event["body"]
    body = event.get("body", "")
    if event.get("isBase64Encoded"):
        try:
            body = base64.b64decode(body).decode("utf-8")
        except Exception as exc:
            raise APIError(400, "Request body is not valid base64 JSON") from exc
    try:
        payload = json.loads(body or "{}")
    except (TypeError, json.JSONDecodeError) as exc:
        raise APIError(400, "Request body must contain valid JSON") from exc
    if not isinstance(payload, dict):
        raise APIError(400, "JSON request body must be an object")
    return payload


def get_service() -> WarmLinkService:
    session = boto3.session.Session()
    dynamodb = session.resource("dynamodb")
    table_name = os.environ["TABLE_NAME"]
    table = dynamodb.Table(table_name)
    client = session.client("dynamodb")
    return WarmLinkService(table, client, table_name)


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Lambda Function URL handler. Authenticates each POST using X-Demo-Key."""
    if not isinstance(event, dict):
        return response(400, {"error": "bad_request", "message": "Event must be a JSON object"})
    request_context = event.get("requestContext")
    if request_context is None:
        request_context = {}
    elif not isinstance(request_context, dict):
        return response(400, {"error": "bad_request", "message": "Request context must be an object"})
    http_context = {}
    if "http" in request_context:
        http_context = request_context["http"]
    if not isinstance(http_context, dict):
        return response(400, {"error": "bad_request", "message": "HTTP context must be an object"})
    raw_method = http_context.get("method") or event.get("httpMethod") or "POST"
    if not isinstance(raw_method, str):
        return response(400, {"error": "bad_request", "message": "HTTP method must be a string"})
    method = raw_method.upper()
    if method == "OPTIONS":
        return {"statusCode": 204, "headers": response(200, {}).get("headers", {}), "body": ""}
    if method != "POST":
        return response(405, {"error": "method_not_allowed", "message": "Use POST"})
    raw_headers = event.get("headers")
    if raw_headers is None:
        raw_headers = {}
    if not isinstance(raw_headers, dict):
        return response(400, {"error": "bad_request", "message": "Headers must be an object"})
    headers = {str(k).lower(): str(v) for k, v in raw_headers.items()}
    supplied = headers.get("x-demo-key", "")
    expected = os.environ.get("DEMO_KEY", "")
    if not expected or not os.environ.get("TABLE_NAME"):
        LOG.error("Required TABLE_NAME or DEMO_KEY environment variable is not configured")
        return response(500, {"error": "configuration_error", "message": "API configuration is incomplete"})
    if not supplied or not hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")):
        return response(401, {"error": "unauthorized", "message": "A valid X-Demo-Key header is required"})
    try:
        body = parse_body(event)
        action = body.get("action")
        if not isinstance(action, str):
            raise APIError(400, "action is required")
        service = get_service()
        if action == "dashboard":
            result, status = service.dashboard(), 200
        elif action == "get_donations":
            result, status = {"donations": service.scan_entities("DONATION")}, 200
        elif action == "add_donation":
            result, status = {"donation": service.add_donation(body)}, 201
        elif action == "get_requests":
            result, status = {"requests": service.scan_entities("REQUEST")}, 200
        elif action == "add_request":
            result, status = {"request": service.add_request(body)}, 201
        elif action == "matches":
            result, status = {"matches": service.matches()}, 200
        elif action == "reserve":
            donation_id = required_text(body, "donationId", 180)
            request_id = required_text(body, "requestId", 180)
            result, status = {"delivery": service.reserve(donation_id, request_id)}, 201
        elif action == "get_deliveries":
            result, status = {"deliveries": service.scan_entities("DELIVERY")}, 200
        elif action == "deliver":
            delivery_id = required_text(body, "deliveryId", 180)
            result, status = {"delivery": service.deliver(delivery_id)}, 200
        elif action == "seed_demo":
            result, status = service.seed_demo(), 200
        else:
            raise APIError(400, "Unknown action")
        return response(status, result)
    except APIError as exc:
        return response(exc.status, {"error": "request_error", "message": exc.message})
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "unknown")
        message = sanitize_validation_message(exc.response.get("Error", {}).get("Message"))
        LOG.error("DynamoDB operation failed code=%s message=%s", code, message)
        return response(500, {"error": "internal_error", "message": "The request could not be completed"})
    except Exception as exc:
        LOG.error("Unhandled WarmLink API error type=%s", type(exc).__name__)
        return response(500, {"error": "internal_error", "message": "The request could not be completed"})
