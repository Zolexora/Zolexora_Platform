"""Inventory operations, item updates, oversell guards, and webhook JSON safety."""
import base64
import hashlib
import hmac
import json

import pytest
from starlette.testclient import TestClient

from catalog import PERMISSIONS
from main import app

ORG = "ZX-ORG-INVOPS-0001"


@pytest.fixture
def client(as_member):
    as_member(*PERMISSIONS, org_id=ORG)
    with TestClient(app) as c:
        assert c.post("/api/v1/stores", json={"code": "S_001", "name": "Main"}).status_code == 201
        assert c.post("/api/v1/selling-points", json={"code": "SP_1", "name": "Counter 1", "assigned_store_code": "S_001"}).status_code == 201
        yield c


def test_update_item_recalculates_valuation_and_product_alias(client):
    res = client.post("/api/v1/products", json={
        "item_code": "UPD-1",
        "description": "Matcha",
        "category": "Beverages",
        "rate": 100,
        "tax_percent": 5,
        "stock_s_001": 4,
    })
    assert res.status_code == 201, res.text
    assert res.json()["total_valuation"] == 400.0

    upd = client.put("/api/v1/items/UPD-1", json={"rate": 150, "status": "Inactive"})
    assert upd.status_code == 200, upd.text
    assert upd.json()["rate"] == 150.0
    assert upd.json()["total_valuation"] == 600.0
    assert upd.json()["status"] == "Inactive"

    upd2 = client.put("/api/v1/products/UPD-1", json={"description": "Ceremonial Matcha"})
    assert upd2.status_code == 200
    assert upd2.json()["description"] == "Ceremonial Matcha"


def test_sale_rejects_oversell_atomically(client):
    assert client.post("/api/v1/items", json={
        "item_code": "OV-1",
        "description": "Croissant",
        "category": "Bakery",
        "rate": 80,
        "stock_s_001": 2,
    }).status_code == 201

    res = client.post("/api/v1/sales", json={
        "selling_point_code": "SP_1",
        "bill_no": "B-OV-1",
        "items": [{"item_code": "OV-1", "quantity": 5}],
    })
    assert res.status_code == 409
    assert client.get("/api/v1/items/OV-1").json()["stock_s_001"] == 2


def test_suppliers_purchases_issuances_requisitions_and_inventory_report(client):
    sup = client.post("/api/v1/suppliers", json={"code": "sup_01", "name": "Roasters Co", "category": "Coffee"})
    assert sup.status_code == 201
    assert sup.json()["code"] == "SUP_01"

    assert client.post("/api/v1/items", json={
        "item_code": "BEANS-1",
        "description": "Arabica Beans",
        "category": "Coffee",
        "rate": 500,
        "tax_percent": 5,
        "stock_s_001": 1,
    }).status_code == 201

    po = client.post("/api/v1/purchases", json={
        "po_invoice_ref": "PO-1001",
        "supplier_code": "SUP_01",
        "store_code": "S_001",
        "lines": [{"item_code": "BEANS-1", "quantity": 10, "unit_cost": 400, "tax_percent": 5}],
    })
    assert po.status_code == 201, po.text
    assert client.get("/api/v1/items/BEANS-1").json()["stock_s_001"] == 11

    iss = client.post("/api/v1/issuances", json={
        "source_store_code": "S_001",
        "destination": "SP_1",
        "recipient": "Barista",
        "item_code": "BEANS-1",
        "quantity": 3,
    })
    assert iss.status_code == 201, iss.text
    assert iss.json()["remaining_stock"] == 8
    assert len(client.get("/api/v1/issuances").json()) >= 1

    req = client.post("/api/v1/requisitions", json={
        "site_code": "SP_1",
        "requested_by": "Barista",
        "item_code": "BEANS-1",
        "item_name": "Arabica Beans",
        "quantity": 5,
        "urgency": "High",
    })
    assert req.status_code == 201
    req_id = req.json()["id"]
    upd_req = client.post(f"/api/v1/requisitions/{req_id}/status", json={"status": "Approved"})
    assert upd_req.status_code == 200
    assert upd_req.json()["status"] == "Approved"

    rep = client.get("/api/v1/reports/inventory")
    assert rep.status_code == 200
    data = rep.json()
    assert data["purchaseCount"] >= 1
    assert data["issuanceCount"] >= 1
    assert data["storeS001Value"] > 0


def test_malformed_webhook_json_returns_400(client, monkeypatch):
    monkeypatch.setenv("IMS_RAZORPAY_WEBHOOK_SECRET", "rzp_hook")
    monkeypatch.setenv("IMS_CASHFREE_PARTNER_API_KEY", "cf_partner")
    app.dependency_overrides.clear()

    bad_body = b"{not-json"
    rzp_sig = hmac.new(b"rzp_hook", bad_body, hashlib.sha256).hexdigest()
    assert client.post("/api/v1/payment/razorpay/webhook", content=bad_body, headers={"X-Razorpay-Signature": rzp_sig}).status_code == 400

    ts = "1700000000"
    cf_sig = base64.b64encode(hmac.new(b"cf_partner", ts.encode() + bad_body, hashlib.sha256).digest()).decode()
    assert client.post("/api/v1/payment/cashfree/webhook", content=bad_body, headers={"x-webhook-timestamp": ts, "x-webhook-signature": cf_sig}).status_code == 400
