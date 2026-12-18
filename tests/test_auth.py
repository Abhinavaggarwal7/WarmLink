import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import lambda_function as backend


def api_event(action, claims=None, body=None, headers=None):
    return {
        "version": "2.0",
        "routeKey": "POST /api",
        "headers": headers or {},
        "requestContext": {
            "http": {"method": "POST", "path": "/api"},
            "authorizer": {"jwt": {"claims": claims}} if claims is not None else {},
        },
        "body": json.dumps(body or {"action": action}),
        "isBase64Encoded": False,
    }


def claims(sub="user-a", groups=None, **overrides):
    value = {
        "sub": sub,
        "iss": "https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_POOL",
        "client_id": "public-client-id",
        "token_use": "access",
        "exp": "4102444800",
        "cognito:groups": groups or [],
    }
    value.update(overrides)
    return value


class FakeService:
    def __init__(self):
        self.donations = [
            {"id": "owned", "ownerSub": "user-a", "donor": "A", "entityType": "DONATION"},
            {"id": "other", "ownerSub": "user-b", "donor": "B", "entityType": "DONATION"},
            {"id": "legacy", "donor": "Legacy", "entityType": "DONATION"},
        ]
        self.requests = [
            {"id": "request-a", "ownerSub": "user-a", "ngo": "Shelter A", "entityType": "REQUEST"},
            {"id": "request-legacy", "ngo": "Legacy Shelter", "entityType": "REQUEST"},
        ]
        self.deliveries = [
            {"id": "delivery-donor", "donorSub": "user-a", "ngoSub": "ngo-a", "entityType": "DELIVERY"},
            {"id": "delivery-ngo", "donorSub": "donor-a", "ngoSub": "user-a", "entityType": "DELIVERY"},
            {"id": "delivery-legacy", "entityType": "DELIVERY"},
        ]
        self.created = None

    def scan_entities(self, entity):
        return {"DONATION": self.donations, "REQUEST": self.requests, "DELIVERY": self.deliveries}[entity]

    def dashboard(self):
        return {"stats": {"availableDonationUnits": 7}, "categoryBreakdown": [], "recentActivities": [{"text": "private"}], "urgentRequirements": [{"ngo": "private"}]}

    def get_snapshot(self):
        return {
            "dashboard": self.dashboard(),
            "donations": {"donations": self.donations},
            "requests": {"requests": self.requests},
            "matches": {"matches": [{"id": "private-match"}]},
            "deliveries": {"deliveries": self.deliveries},
        }

    def add_donation(self, data, owner_sub=None):
        self.created = (data, owner_sub)
        return {"id": "created", "ownerSub": owner_sub}


class CognitoRBACHandlerTests(unittest.TestCase):
    ENV = {
        "AUTH_MODE": "cognito",
        "TABLE_NAME": "WarmLink",
        "COGNITO_ISSUER": "https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_POOL",
        "COGNITO_APP_CLIENT_ID": "public-client-id",
        "DEMO_KEY": "placeholder-demo-secret",
    }

    def call(self, event, service=None):
        with patch.dict("os.environ", self.ENV, clear=False), patch.object(
            backend, "get_service", return_value=service or FakeService()
        ):
            return backend.lambda_handler(event, None)

    def test_role_action_permissions_are_least_privilege(self):
        self.assertEqual(backend.ROLE_ACTIONS["DONOR"], {"snapshot", "dashboard", "get_donations", "add_donation", "parse_donation", "get_deliveries"})
        self.assertEqual(backend.ROLE_ACTIONS["NGO"], {"snapshot", "dashboard", "get_requests", "add_request", "parse_request", "get_deliveries"})
        self.assertIn("reserve", backend.ROLE_ACTIONS["COORDINATOR"])
        self.assertIn("deliver", backend.ROLE_ACTIONS["COORDINATOR"])
        self.assertNotIn("seed_demo", backend.ROLE_ACTIONS["COORDINATOR"])
        with patch.dict("os.environ", self.ENV, clear=False):
            for group in [[], ["DONOR"], ["NGO"], ["COORDINATOR"], ["NGO", "COORDINATOR"]]:
                principal = backend.request_principal(api_event("snapshot", claims(groups=group)))
                self.assertEqual(principal["role"], "COORDINATOR" if "COORDINATOR" in group else "NGO" if "NGO" in group else "DONOR")

    def test_http_api_stringified_groups_and_group_free_donors_are_supported(self):
        cases = [
            ("[NGO]", "NGO"),
            ("[NGO COORDINATOR]", "COORDINATOR"),
            ("[\"NGO\", \"COORDINATOR\"]", "COORDINATOR"),
            ("NGO", "NGO"),
            ("NGO,COORDINATOR", "COORDINATOR"),
            ("[]", "DONOR"),
            ("", "DONOR"),
            (None, "DONOR"),
            ("unrecognized-group", "DONOR"),
            ({"unexpected": "shape"}, "DONOR"),
            (["COORDINATOR", 42], "DONOR"),
        ]
        with patch.dict("os.environ", self.ENV, clear=False):
            for group_claim, expected_role in cases:
                with self.subTest(group_claim_type=type(group_claim).__name__):
                    principal = backend.request_principal(
                        api_event("snapshot", claims(**{"cognito:groups": group_claim}))
                    )
                    self.assertEqual(principal["role"], expected_role)

            no_group_claim = claims()
            no_group_claim.pop("cognito:groups")
            self.assertEqual(backend.request_principal(api_event("snapshot", no_group_claim))["role"], "DONOR")

    def test_api_gateway_expiration_string_and_json_number_are_both_valid(self):
        with patch.dict("os.environ", self.ENV, clear=False):
            for expiration in ["4102444800", 4102444800]:
                with self.subTest(exp_type=type(expiration).__name__):
                    principal = backend.request_principal(api_event("snapshot", claims(exp=expiration)))
                    self.assertEqual(principal["role"], "DONOR")

    def test_auth_rejection_diagnostics_log_types_and_field_names_only(self):
        event = api_event("snapshot", claims(sub="private-subject", iss="https://untrusted.invalid"))
        with patch.dict("os.environ", self.ENV, clear=False), self.assertLogs(backend.LOG, level="WARNING") as captured:
            result = backend.lambda_handler(event, None)
        self.assertEqual(result["statusCode"], 401)
        joined = "\n".join(captured.output)
        self.assertIn("warmlink_auth_rejected", joined)
        self.assertIn("claim_validation_failed:iss", joined)
        self.assertIn('"iss":"str"', joined)
        self.assertNotIn("private-subject", joined)
        self.assertNotIn("untrusted.invalid", joined)

    def test_forbidden_actions_return_403_before_service_access(self):
        forbidden = [
            ("DONOR", "matches"), ("DONOR", "reserve"), ("DONOR", "deliver"), ("DONOR", "parse_request"),
            ("NGO", "matches"), ("NGO", "reserve"), ("NGO", "deliver"), ("NGO", "parse_donation"),
        ]
        for role, action in forbidden:
            with self.subTest(role=role, action=action), patch.dict("os.environ", self.ENV, clear=False), patch.object(
                backend, "get_service", side_effect=AssertionError("Forbidden actions must not read DynamoDB")
            ):
                event = api_event(action, claims(groups=[role]))
                result = backend.lambda_handler(event, None)
                self.assertEqual(result["statusCode"], 403)

    def test_missing_malformed_expired_and_untrusted_claims_fail_closed(self):
        malformed = [
            None,
            claims(sub=""),
            claims(token_use="id"),
            claims(iss="https://attacker.invalid"),
            claims(client_id="another-client"),
            claims(exp="not-a-time"),
            claims(exp="1"),
        ]
        for claim_set in malformed:
            with self.subTest(claims=claim_set), patch.dict("os.environ", self.ENV, clear=False):
                result = backend.lambda_handler(api_event("snapshot", claim_set), None)
                self.assertEqual(result["statusCode"], 401)
        old_payload = api_event("snapshot", claims())
        old_payload.pop("version")
        with patch.dict("os.environ", self.ENV, clear=False):
            self.assertEqual(backend.lambda_handler(old_payload, None)["statusCode"], 401)

    def test_production_does_not_accept_demo_key_as_authentication_fallback(self):
        event = api_event("snapshot", headers={"x-demo-key": "placeholder-demo-secret"})
        with patch.dict("os.environ", self.ENV, clear=False):
            result = backend.lambda_handler(event, None)
        self.assertEqual(result["statusCode"], 401)
        self.assertNotIn("DEMO_KEY", result["body"])

    def test_production_configuration_missing_fails_closed_even_with_demo_key(self):
        event = api_event("snapshot", headers={"x-demo-key": "placeholder-demo-secret"})
        with patch.dict("os.environ", {"AUTH_MODE": "cognito", "TABLE_NAME": "WarmLink", "DEMO_KEY": "placeholder-demo-secret"}, clear=True):
            result = backend.lambda_handler(event, None)
        self.assertEqual(result["statusCode"], 500)
        self.assertEqual(json.loads(result["body"])["error"], "configuration_error")

    def test_snapshot_and_lists_are_scoped_and_legacy_rows_are_coordinator_only(self):
        service = FakeService()
        donor_snapshot = json.loads(self.call(api_event("snapshot", claims()), service)["body"])
        self.assertEqual([row["id"] for row in donor_snapshot["donations"]["donations"]], ["owned"])
        self.assertEqual(donor_snapshot["requests"]["requests"], [])
        self.assertEqual([row["id"] for row in donor_snapshot["deliveries"]["deliveries"]], ["delivery-donor"])
        self.assertEqual(donor_snapshot["matches"]["matches"], [])
        self.assertEqual(donor_snapshot["dashboard"]["stats"], {"availableDonationUnits": 7})
        self.assertEqual(donor_snapshot["dashboard"]["recentActivities"], [])
        self.assertEqual(donor_snapshot["dashboard"]["urgentRequirements"], [])
        self.assertNotIn("ownerSub", donor_snapshot["donations"]["donations"][0])

        ngo_snapshot = json.loads(self.call(api_event("snapshot", claims("user-a", ["NGO"])), service)["body"])
        self.assertEqual([row["id"] for row in ngo_snapshot["requests"]["requests"]], ["request-a"])
        self.assertEqual([row["id"] for row in ngo_snapshot["deliveries"]["deliveries"]], ["delivery-ngo"])
        self.assertEqual(json.loads(self.call(api_event("get_donations", claims()), service)["body"])["donations"][0]["id"], "owned")

        coordinator = json.loads(self.call(api_event("snapshot", claims("coord", ["COORDINATOR"])), service)["body"])
        self.assertEqual(len(coordinator["donations"]["donations"]), 3)
        self.assertEqual(len(coordinator["requests"]["requests"]), 2)
        self.assertEqual(len(coordinator["deliveries"]["deliveries"]), 3)

    def test_request_body_cannot_assign_role_or_owner_and_server_sets_owner_from_sub(self):
        class WriteClient:
            def put_item(self, **params):
                self.item = backend.native_item(params["Item"])

        client = WriteClient()
        service = backend.WarmLinkService(client, "WarmLink")
        body = {"action": "add_donation", "donor": "Example", "category": "Blankets", "quantity": 2, "locality": "Chowk", "role": "COORDINATOR", "ownerSub": "attacker"}
        result = self.call(api_event("add_donation", claims("verified-sub", []), body), service)
        self.assertEqual(result["statusCode"], 201)
        self.assertEqual(client.item["ownerSub"], "verified-sub")
        self.assertNotIn("role", client.item)
        self.assertEqual(body["ownerSub"], "attacker")
        self.assertNotEqual(client.item["ownerSub"], body["ownerSub"])

        escalated = api_event("matches", claims("user-a", []), {"action": "matches", "role": "COORDINATOR"})
        self.assertEqual(self.call(escalated, service)["statusCode"], 403)

    def test_seed_demo_is_forbidden_in_cognito_mode_even_for_coordinator(self):
        result = self.call(api_event("seed_demo", claims("coord", ["COORDINATOR"])))
        self.assertEqual(result["statusCode"], 403)

    def test_local_demo_mode_remains_available_and_demo_seed_remains_local_only(self):
        event = {"requestContext": {"http": {"method": "POST"}}, "headers": {"x-demo-key": "local-placeholder"}, "body": json.dumps({"action": "snapshot"})}
        with patch.dict("os.environ", {"AUTH_MODE": "local", "TABLE_NAME": "WarmLink", "DEMO_KEY": "local-placeholder"}, clear=False), patch.object(
            backend, "get_service", return_value=FakeService()
        ):
            self.assertEqual(backend.lambda_handler(event, None)["statusCode"], 200)


if __name__ == "__main__":
    unittest.main()
