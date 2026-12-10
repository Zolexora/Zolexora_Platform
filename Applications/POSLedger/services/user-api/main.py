import os
import json
import math
import asyncio
import logging
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import segno
import hashlib
import hmac
from contextlib import asynccontextmanager
from typing import List, Optional, Dict, Any
from fastapi import FastAPI, Depends, HTTPException, Query, status, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse

try:
    from .utils import now_utc_iso, today_utc_str, generate_id
    from .db import db
    from .auth import get_current_user, require
    from .catalog import register_catalog
    from .models import (
        ItemCreate, ItemResponse, ItemUpdate, SaleRequest, StockAdjustRequest,
        DashboardMetrics, UserProfile, AggregatorStatusUpdate, DiningBenefitVerify,
        AggregatorChannelConfig, TestWebhookRequest, PaymentHandleConfig,
        GenerateDynamicQrRequest, PaymentVerifyRequest, TerminalSettingsConfig, CustomerModel,
        PosTableModel, CashDrawerLogModel, StoreRequest, SellingPointRequest,
        SupplierRequest, PurchaseRequest, IssuanceRequest, RequisitionRequest, RequisitionStatusUpdate
    )
    from .payments import (
        PaymentEngine, PaymentError, RazorpayOrderRequest, RazorpayVerifyRequest,
        CashfreeOrderRequest, CashfreeVerifyRequest, cashfree_webhook_ok, razorpay_webhook_ok, to_paise
    )
    from .gateways import PROVIDERS, ConnectionRejected, public_url, seal, unseal
except ImportError:
    from utils import now_utc_iso, today_utc_str, generate_id
    from db import db
    from auth import get_current_user, require
    from catalog import register_catalog
    from models import (
        ItemCreate, ItemResponse, ItemUpdate, SaleRequest, StockAdjustRequest,
        DashboardMetrics, UserProfile, AggregatorStatusUpdate, DiningBenefitVerify,
        AggregatorChannelConfig, TestWebhookRequest, PaymentHandleConfig,
        GenerateDynamicQrRequest, PaymentVerifyRequest, TerminalSettingsConfig, CustomerModel,
        PosTableModel, CashDrawerLogModel, StoreRequest, SellingPointRequest,
        SupplierRequest, PurchaseRequest, IssuanceRequest, RequisitionRequest, RequisitionStatusUpdate
    )
    from payments import (
        PaymentEngine, PaymentError, RazorpayOrderRequest, RazorpayVerifyRequest,
        CashfreeOrderRequest, CashfreeVerifyRequest, cashfree_webhook_ok, razorpay_webhook_ok, to_paise
    )
    from gateways import PROVIDERS, ConnectionRejected, public_url, seal, unseal


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.init()
    await register_catalog()
    yield


app = FastAPI(
    title="Zolexora IMS User Application API",
    version="2.0.0",
    lifespan=lifespan
)

raw_origins = os.getenv("CORS_ALLOWED_ORIGINS", "*")
if raw_origins.strip() == "*":
    cors_origins = ["*"]
    allow_credentials = False
else:
    cors_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]
    allow_credentials = True

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
@app.get("/api/v1/health")
async def health():
    return {"status": "healthy", "service": "ims-user-api", "database": "SQLite"}


# --- Dashboard ---
@app.get("/api/v1/dashboard/metrics", response_model=DashboardMetrics)
async def get_metrics(user: UserProfile = Depends(require("ims:dashboard:view"))):
    org_id = user.org_id
    today = today_utc_str()

    stats = await db.fetch_one(
        """
        SELECT count(*) as skus, coalesce(sum(total_valuation), 0) as val,
               count(CASE WHEN total_stock <= min_stock THEN 1 END) as low
        FROM products WHERE org_id = ?;
        """,
        [org_id]
    )
    sales = await db.fetch_one(
        "SELECT coalesce(sum(total_amount), 0) as s FROM selling_point_sales WHERE org_id = ? AND date = ?;",
        [org_id, today]
    )
    purchases = await db.fetch_one(
        "SELECT coalesce(sum(total_amount), 0) as p FROM supplier_transactions WHERE org_id = ? AND timestamp LIKE ?;",
        [org_id, f"{today}%"]
    )
    expenses = await db.fetch_one(
        "SELECT coalesce(sum(amount), 0) as e FROM selling_point_expenses WHERE org_id = ? AND date = ?;",
        [org_id, today]
    )
    stores = await db.fetch_one("SELECT count(*) as c FROM stores WHERE org_id = ? AND status='Active';", [org_id])
    sps = await db.fetch_one("SELECT count(*) as c FROM selling_points WHERE org_id = ? AND status='Active';", [org_id])

    return DashboardMetrics(
        totalSKUs=stats["skus"] if stats else 0,
        totalStockValuation=round(stats["val"], 2) if stats else 0.0,
        lowStockAlerts=stats["low"] if stats else 0,
        totalTodaySales=round(sales["s"], 2) if sales else 0.0,
        totalTodayPurchases=round(purchases["p"], 2) if purchases else 0.0,
        totalTodayExpenses=round(expenses["e"], 2) if expenses else 0.0,
        activeStores=stores["c"] if stores else 0,
        activeSellingPoints=sps["c"] if sps else 0,
        currency="₹"
    )


# --- Products / Items ---
@app.get("/api/v1/items", response_model=List[ItemResponse])
@app.get("/api/v1/products", response_model=List[ItemResponse])
async def list_items(
    search: Optional[str] = None,
    category: Optional[str] = None,
    user: UserProfile = Depends(require("ims:items:view"))
):
    sql = "SELECT * FROM products WHERE org_id = ?"
    params = [user.org_id]

    if category:
        sql += " AND category = ?"
        params.append(category)

    if search:
        sql += " AND (item_code LIKE ? OR description LIKE ?)"
        pattern = f"%{search}%"
        params.extend([pattern, pattern])

    sql += " ORDER BY item_code ASC"
    return await db.query(sql, params)


@app.get("/api/v1/items/{item_code}", response_model=ItemResponse)
async def get_item(item_code: str, user: UserProfile = Depends(require("ims:items:view"))):
    row = await db.fetch_one("SELECT * FROM products WHERE item_code = ? AND org_id = ?;", [item_code, user.org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Item not found")
    return row


@app.post("/api/v1/items", response_model=ItemResponse, status_code=201)
@app.post("/api/v1/products", response_model=ItemResponse, status_code=201)
async def create_item(item: ItemCreate, user: UserProfile = Depends(require("ims:items:manage"))):
    exists = await db.fetch_one("SELECT item_code FROM products WHERE org_id = ? AND item_code = ?;", [user.org_id, item.item_code])
    if exists:
        raise HTTPException(status_code=400, detail="Item code already exists")

    total_stock = item.stock_s_001 + item.stock_s_002 + item.central_stock
    val = round(total_stock * item.rate, 2)
    now = now_utc_iso()

    sql = """
    INSERT INTO products (
        item_code, org_id, description, category, category_code, uom, rate, tax_percent,
        min_stock, stock_s_001, stock_s_002, central_stock, total_stock, total_valuation,
        preferred_supplier_code, status, last_updated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    """
    await db.execute(sql, [
        item.item_code, user.org_id, item.description, item.category, item.category_code,
        item.uom, item.rate, item.tax_percent, item.min_stock, item.stock_s_001,
        item.stock_s_002, item.central_stock, total_stock, val, item.preferred_supplier_code,
        item.status, now
    ])
    return await get_item(item.item_code, user)


@app.put("/api/v1/items/{item_code}", response_model=ItemResponse)
@app.put("/api/v1/products/{item_code}", response_model=ItemResponse)
async def update_item(item_code: str, item: ItemUpdate, user: UserProfile = Depends(require("ims:items:manage"))):
    existing = await get_item(item_code, user)
    updates = item.model_dump(exclude_unset=True)
    if not updates:
        return existing

    updates["last_updated"] = now_utc_iso()
    rate = updates.get("rate", existing["rate"])
    updates["total_valuation"] = round(existing["total_stock"] * rate, 2)

    clauses = [f"{k} = ?" for k in updates.keys()]
    params = list(updates.values()) + [item_code, user.org_id]
    await db.execute(f"UPDATE products SET {', '.join(clauses)} WHERE item_code = ? AND org_id = ?;", params)
    return await get_item(item_code, user)


STOCK_COLUMNS = {"S_001": "stock_s_001", "S_002": "stock_s_002"}


async def _move_stock(org_id: str, item_code: str, store_code: Optional[str], change: float, now: str, conn=db) -> None:
    """Relative update, so two tills or screens never overwrite each other's count. Never below zero."""
    col = STOCK_COLUMNS.get(store_code or "", "central_stock")
    await conn.execute(
        f"UPDATE products SET {col} = MAX(0, {col} + ?), last_updated = ? WHERE org_id = ? AND item_code = ?;",
        [change, now, org_id, item_code],
    )
    await conn.execute(
        "UPDATE products SET total_stock = stock_s_001 + stock_s_002 + central_stock, "
        "total_valuation = ROUND((stock_s_001 + stock_s_002 + central_stock) * rate, 2) WHERE org_id = ? AND item_code = ?;",
        [org_id, item_code],
    )


@app.post("/api/v1/items/{item_code}/adjust", response_model=ItemResponse)
async def adjust_stock(item_code: str, req: StockAdjustRequest, user: UserProfile = Depends(require("ims:stock:adjust", "ims:purchases:create", "ims:issuance:create"))):
    await get_item(item_code, user)  # 404 if it is not this business's item
    await _move_stock(user.org_id, item_code, req.store_code, req.adjustment, now_utc_iso())
    return await get_item(item_code, user)


@app.delete("/api/v1/items/{item_code}")
async def delete_item(item_code: str, user: UserProfile = Depends(require("ims:items:manage"))):
    await db.execute("DELETE FROM products WHERE item_code = ? AND org_id = ?;", [item_code, user.org_id])
    return {"success": True, "message": f"Item {item_code} deleted"}


# --- Stores & Selling Points ---
@app.get("/api/v1/stores")
async def list_stores(user: UserProfile = Depends(get_current_user)):
    return await db.query("SELECT * FROM stores WHERE org_id = ? ORDER BY code ASC;", [user.org_id])


@app.get("/api/v1/selling-points")
async def list_selling_points(user: UserProfile = Depends(get_current_user)):
    return await db.query("SELECT * FROM selling_points WHERE org_id = ? ORDER BY code ASC;", [user.org_id])


@app.post("/api/v1/stores", status_code=201)
async def save_store(body: StoreRequest, user: UserProfile = Depends(require("ims:sites:manage"))):
    await db.execute(
        "INSERT INTO stores (org_id, code, name, type, status, description) VALUES (?, ?, ?, ?, 'Active', ?) "
        "ON CONFLICT (org_id, code) DO UPDATE SET name = excluded.name, type = excluded.type, description = excluded.description;",
        [user.org_id, body.code, body.name.strip(), body.type, body.description],
    )
    return await db.fetch_one("SELECT * FROM stores WHERE org_id = ? AND code = ?;", [user.org_id, body.code])


@app.post("/api/v1/selling-points", status_code=201)
async def save_selling_point(body: SellingPointRequest, user: UserProfile = Depends(require("ims:sites:manage"))):
    code = body.code.strip().upper()
    if not await db.fetch_one("SELECT code FROM stores WHERE org_id = ? AND code = ?;", [user.org_id, body.assigned_store_code]):
        raise HTTPException(status_code=400, detail=f"Add store {body.assigned_store_code} first")
    await db.execute(
        "INSERT INTO selling_points (org_id, code, name, assigned_store_code, type, status) VALUES (?, ?, ?, ?, ?, 'Active') "
        "ON CONFLICT (org_id, code) DO UPDATE SET name = excluded.name, assigned_store_code = excluded.assigned_store_code, type = excluded.type;",
        [user.org_id, code, body.name.strip(), body.assigned_store_code, body.type],
    )
    return await db.fetch_one("SELECT * FROM selling_points WHERE org_id = ? AND code = ?;", [user.org_id, code])


# --- Suppliers ---
@app.get("/api/v1/suppliers")
async def list_suppliers(user: UserProfile = Depends(require("ims:suppliers:view"))):
    return await db.query("SELECT * FROM suppliers WHERE org_id = ? ORDER BY code ASC;", [user.org_id])


@app.post("/api/v1/suppliers", status_code=201)
async def save_supplier(body: SupplierRequest, user: UserProfile = Depends(require("ims:suppliers:manage"))):
    code = body.code.strip().upper()
    await db.execute(
        "INSERT INTO suppliers (org_id, code, name, category, contact_person, phone, email, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(org_id, code) DO UPDATE SET name = excluded.name, category = excluded.category, "
        "contact_person = excluded.contact_person, phone = excluded.phone, email = excluded.email, status = excluded.status;",
        [user.org_id, code, body.name.strip(), body.category, body.contact_person, body.phone, body.email, body.status],
    )
    return await db.fetch_one("SELECT * FROM suppliers WHERE org_id = ? AND code = ?;", [user.org_id, code])


# --- Purchases, Issuances & Requisitions ---
@app.post("/api/v1/purchases", status_code=201)
async def record_purchase(body: PurchaseRequest, user: UserProfile = Depends(require("ims:purchases:create"))):
    sup = await db.fetch_one("SELECT code, name FROM suppliers WHERE org_id = ? AND code = ?;", [user.org_id, body.supplier_code.strip().upper()])
    sup_name = sup["name"] if sup else body.supplier_code
    now = now_utc_iso()
    async with db.transaction() as tx:
        for line in body.lines:
            prod = await tx.fetch_one("SELECT * FROM products WHERE org_id = ? AND item_code = ?;", [user.org_id, line.item_code])
            if not prod:
                raise HTTPException(status_code=400, detail=f"Unknown item {line.item_code}")
            line_total = round(line.quantity * line.unit_cost * (1 + line.tax_percent / 100.0), 2)
            await tx.execute(
                "INSERT INTO supplier_transactions (org_id, id, timestamp, supplier_code, supplier_name, item_code, item_description, "
                "category, quantity, uom, rate, tax_percent, total_amount, receiving_store_code, receiving_store_name, po_invoice_ref, received_by, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);",
                [user.org_id, generate_id("PO"), now, body.supplier_code.strip().upper(), sup_name, line.item_code,
                 prod["description"], prod["category"], line.quantity, prod["uom"], line.unit_cost, line.tax_percent,
                 line_total, body.store_code, body.store_code, body.po_invoice_ref.strip(), user.name, body.notes],
            )
            await _move_stock(user.org_id, line.item_code, body.store_code, line.quantity, now, tx)
    return {"success": True, "po_invoice_ref": body.po_invoice_ref.strip(), "lines_recorded": len(body.lines)}


@app.get("/api/v1/issuances")
async def list_issuances(user: UserProfile = Depends(require("ims:items:view", "ims:issuance:create"))):
    return await db.query("SELECT * FROM issuance_transactions WHERE org_id = ? ORDER BY timestamp DESC LIMIT 200;", [user.org_id])


@app.post("/api/v1/issuances", status_code=201)
async def record_issuance(body: IssuanceRequest, user: UserProfile = Depends(require("ims:issuance:create"))):
    now = now_utc_iso()
    voucher_no = (body.voucher_no or "").strip() or generate_id("ISS")
    store_col = STOCK_COLUMNS.get(body.source_store_code, "central_stock")
    async with db.transaction() as tx:
        prod = await tx.fetch_one("SELECT * FROM products WHERE org_id = ? AND item_code = ?;", [user.org_id, body.item_code])
        if not prod:
            raise HTTPException(status_code=400, detail=f"Unknown item {body.item_code}")
        available = float(prod.get(store_col) or 0)
        if available < body.quantity:
            raise HTTPException(status_code=409, detail=f"Insufficient stock in {body.source_store_code}: {available} available")
        unit_rate = float(prod["rate"] or 0)
        total_value = round(body.quantity * unit_rate, 2)
        iss_id = generate_id("ISS")
        await tx.execute(
            "INSERT INTO issuance_transactions (org_id, id, timestamp, type, item_code, item_description, quantity, uom, "
            "from_store_code, from_store_name, to_selling_point_code, to_selling_point_name, unit_rate, total_value, "
            "requisition_ref, issued_by, status, notes) VALUES (?, ?, ?, 'DISBURSEMENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved', ?);",
            [user.org_id, iss_id, now, prod["item_code"], prod["description"], body.quantity, prod["uom"],
             body.source_store_code, body.source_store_code, body.destination, body.recipient, unit_rate, total_value,
             voucher_no, body.authorized_by or user.name, body.purpose],
        )
        await _move_stock(user.org_id, body.item_code, body.source_store_code, -body.quantity, now, tx)
        row = await tx.fetch_one("SELECT * FROM issuance_transactions WHERE org_id = ? AND id = ?;", [user.org_id, iss_id])
        return {**row, "remaining_stock": available - body.quantity}


@app.get("/api/v1/requisitions")
async def list_requisitions(user: UserProfile = Depends(require("ims:requisitions:manage", "ims:items:view"))):
    return await db.query("SELECT * FROM requisitions WHERE org_id = ? ORDER BY created_at DESC LIMIT 200;", [user.org_id])


@app.post("/api/v1/requisitions", status_code=201)
async def create_requisition(body: RequisitionRequest, user: UserProfile = Depends(require("ims:requisitions:manage"))):
    now = now_utc_iso()
    req_id = generate_id("REQ")
    req_number = f"REQ-{today_utc_str()[:4]}-{req_id.split('_')[-1][:4]}"
    await db.execute(
        "INSERT INTO requisitions (org_id, id, req_number, request_date, site_code, requested_by, item_code, item_name, "
        "quantity, uom, urgency, status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?);",
        [user.org_id, req_id, req_number, today_utc_str(), body.site_code.strip(), body.requested_by.strip(),
         body.item_code, body.item_name.strip(), body.quantity, body.uom, body.urgency, body.notes, now, now],
    )
    return await db.fetch_one("SELECT * FROM requisitions WHERE org_id = ? AND id = ?;", [user.org_id, req_id])


@app.post("/api/v1/requisitions/{req_id}/status")
async def update_requisition_status(req_id: str, body: RequisitionStatusUpdate, user: UserProfile = Depends(require("ims:requisitions:manage"))):
    row = await db.fetch_one("SELECT * FROM requisitions WHERE org_id = ? AND id = ?;", [user.org_id, req_id])
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    await db.execute(
        "UPDATE requisitions SET status = ?, updated_at = ? WHERE org_id = ? AND id = ?;",
        [body.status, now_utc_iso(), user.org_id, req_id],
    )
    return await db.fetch_one("SELECT * FROM requisitions WHERE org_id = ? AND id = ?;", [user.org_id, req_id])


@app.get("/api/v1/reports/inventory")
async def get_inventory_reports(user: UserProfile = Depends(require("ims:reports:view"))):
    items = await db.query("SELECT * FROM products WHERE org_id = ?;", [user.org_id])
    total_val = sum(float(p.get("total_valuation") or 0) for p in items)
    s1_val = sum(float(p.get("stock_s_001") or 0) * float(p.get("rate") or 0) for p in items)
    s2_val = sum(float(p.get("stock_s_002") or 0) * float(p.get("rate") or 0) for p in items)
    central_val = sum(float(p.get("central_stock") or 0) * float(p.get("rate") or 0) for p in items)

    cat_map: Dict[str, Dict[str, Any]] = {}
    for p in items:
        cat = p.get("category") or "Uncategorized"
        entry = cat_map.setdefault(cat, {"category": cat, "count": 0, "value": 0.0})
        entry["count"] += 1
        entry["value"] += float(p.get("total_valuation") or 0)
    by_category = [
        {
            "category": c["category"],
            "count": c["count"],
            "value": round(c["value"], 2),
            "share": round((c["value"] / total_val * 100.0), 1) if total_val > 0 else 0.0,
        }
        for c in sorted(cat_map.values(), key=lambda x: x["value"], reverse=True)
    ]

    sales_by_item = {
        r["item_code"]: float(r["qty"] or 0)
        for r in await db.query(
            "SELECT item_code, coalesce(sum(quantity), 0) as qty FROM selling_point_sales WHERE org_id = ? GROUP BY item_code;",
            [user.org_id],
        )
        if r.get("item_code")
    }
    movement = []
    for p in items:
        sold = sales_by_item.get(p["item_code"], 0.0)
        stock = float(p.get("total_stock") or 0)
        velocity = "High" if sold >= 50 else "Medium" if sold >= 10 else "Slow"
        daily = sold / 30.0 if sold > 0 else 0.0
        turnover_days = int(round(stock / daily)) if daily > 0 else None
        movement.append({
            "code": p["item_code"],
            "name": p["description"],
            "velocity": velocity,
            "soldUnits": round(sold, 2),
            "currentStock": stock,
            "turnoverDays": turnover_days,
        })
    movement.sort(key=lambda x: x["soldUnits"], reverse=True)

    purchases = await db.fetch_one(
        "SELECT count(*) as count, coalesce(sum(total_amount), 0) as total FROM supplier_transactions WHERE org_id = ?;",
        [user.org_id],
    )
    issuances = await db.fetch_one(
        "SELECT count(*) as count, coalesce(sum(total_value), 0) as total FROM issuance_transactions WHERE org_id = ?;",
        [user.org_id],
    )
    return {
        "totalBookValue": round(total_val, 2),
        "storeS001Value": round(s1_val, 2),
        "storeS002Value": round(s2_val, 2),
        "centralValue": round(central_val, 2),
        "categoryValuation": by_category,
        "movement": movement,
        "purchaseCount": purchases["count"] if purchases else 0,
        "purchaseTotal": round(float(purchases["total"] or 0), 2) if purchases else 0.0,
        "issuanceCount": issuances["count"] if issuances else 0,
        "issuanceTotal": round(float(issuances["total"] or 0), 2) if issuances else 0.0,
    }


# --- Transactions & POS ---
@app.get("/api/v1/transactions")
async def list_transactions(limit: int = 50, user: UserProfile = Depends(require("ims:reports:view", "ims:orders:view", "ims:items:view"))):
    sales = await db.query(
        "SELECT id, timestamp, 'SALE' as txn_type, bill_no, customer_name, item_name, quantity, total_amount, payment_mode FROM selling_point_sales WHERE org_id = ? ORDER BY timestamp DESC LIMIT ?;",
        [user.org_id, limit]
    )
    purchases = await db.query(
        "SELECT id, timestamp, 'PURCHASE' as txn_type, po_invoice_ref as bill_no, supplier_name as customer_name, item_description as item_name, quantity, total_amount, 'PO' as payment_mode FROM supplier_transactions WHERE org_id = ? ORDER BY timestamp DESC LIMIT ?;",
        [user.org_id, limit]
    )
    combined = sorted(sales + purchases, key=lambda x: str(x.get("timestamp", "")), reverse=True)
    return combined[:limit]


def bill_total(lines: List[tuple], discount: float) -> tuple:
    """lines = [(quantity, rate, tax_percent)]. The discount is spread over the lines before tax; the
    bill is rounded to the rupee (the POS shows the same number). Returns (line amounts, total)."""
    subtotal = sum(q * r for q, r, _ in lines)
    if discount > subtotal + 0.005:
        raise HTTPException(status_code=400, detail="Discount is more than the bill")
    keep = 1 - (discount / subtotal if subtotal else 0)
    amounts = [round(q * r * keep * (1 + t / 100), 2) for q, r, t in lines]
    return amounts, float(math.floor(sum(q * r * keep * (1 + t / 100) for q, r, t in lines) + 0.5))


@app.post("/api/v1/sales", status_code=201)
async def record_sale(sale: SaleRequest, user: UserProfile = Depends(require("ims:pos:sell"))):
    sp = await db.fetch_one("SELECT * FROM selling_points WHERE org_id = ? AND code = ?;", [user.org_id, sale.selling_point_code])
    if not sp:
        raise HTTPException(status_code=400, detail=f"Unknown selling point {sale.selling_point_code}")
    bill_no = (sale.bill_no or "").strip() or f"BILL-{generate_id('')}"
    if await db.fetch_one("SELECT id FROM selling_point_sales WHERE org_id = ? AND bill_no = ? LIMIT 1;", [user.org_id, bill_no]):
        raise HTTPException(status_code=409, detail=f"Bill {bill_no} is already recorded")

    prods = []
    for item in sale.items:
        prod = await db.fetch_one("SELECT * FROM products WHERE org_id = ? AND item_code = ?;", [user.org_id, item.item_code])
        if not prod:
            raise HTTPException(status_code=400, detail=f"Unknown item {item.item_code}")
        prods.append(prod)
    amounts, total = bill_total([(i.quantity, p["rate"], p["tax_percent"]) for i, p in zip(sale.items, prods)], sale.discount_amount)

    payment_status = "Completed"
    if sale.payment_mode == "UPI" or sale.payment_id:
        pay = sale.payment_id and await db.fetch_one("SELECT * FROM payments WHERE org_id = ? AND id = ?;", [user.org_id, sale.payment_id])
        if not pay or pay["status"] not in ("PAID", "MANUAL"):
            raise HTTPException(status_code=402, detail="UPI sale needs a confirmed payment")
        if pay["bill_no"] != bill_no or abs(pay["amount"] - total) > 0.005:
            raise HTTPException(status_code=409, detail=f"Payment is for bill {pay['bill_no']} ₹{pay['amount']}, not {bill_no} ₹{total}")
        payment_status = "Paid" if pay["status"] == "PAID" else "Confirmed by cashier"

    now, date_str = now_utc_iso(), today_utc_str()
    store_col = STOCK_COLUMNS.get(sp.get("assigned_store_code") or "", "central_stock")
    # The whole bill is saved or none of it is; the bill-number and stock checks run inside the
    # transaction so two tills submitting the same bill or competing for the last unit stay consistent.
    async with db.transaction() as tx:
        if await tx.fetch_one("SELECT id FROM selling_point_sales WHERE org_id = ? AND bill_no = ? LIMIT 1;", [user.org_id, bill_no]):
            raise HTTPException(status_code=409, detail=f"Bill {bill_no} is already recorded")
        for item, prod, amount in zip(sale.items, prods, amounts):
            cur = await tx.fetch_one(f"SELECT {store_col} as stock FROM products WHERE org_id = ? AND item_code = ?;", [user.org_id, item.item_code])
            available = float((cur or {}).get("stock") or 0)
            if available < item.quantity:
                raise HTTPException(status_code=409, detail=f"Insufficient stock for {item.item_code}: {available} available, {item.quantity} requested")
            await tx.execute(
                "INSERT INTO selling_point_sales (id, org_id, timestamp, date, selling_point_code, selling_point_name, bill_no, "
                "customer_name, item_code, item_name, category, quantity, uom, rate, tax_percent, total_amount, payment_mode, "
                "payment_status, payment_id, cashier, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);",
                [generate_id("SALE"), user.org_id, now, date_str, sp["code"], sp["name"], bill_no, sale.customer_name,
                 item.item_code, prod["description"], prod["category"], item.quantity, prod["uom"], prod["rate"],
                 prod["tax_percent"], amount, sale.payment_mode, payment_status, sale.payment_id, user.name, sale.notes],
            )
            await _move_stock(user.org_id, item.item_code, sp.get("assigned_store_code"), -item.quantity, now, tx)

    return {"success": True, "bill_no": bill_no, "total_amount": total, "payment_status": payment_status}


# --- Auth ---
@app.get("/api/v1/auth/me")
async def get_me(user: UserProfile = Depends(get_current_user)):
    return user


# --- Online Platforms & Food Aggregators (UrbanPiper, Swiggy, Zomato, Dineout, ONDC) ---
_aggregator_platforms = [
    {
        "id": "urbanpiper",
        "name": "UrbanPiper Hub (Swiggy + Zomato + Dineout)",
        "channel_type": "Aggregator Middleware",
        "connected": False,
        "status": "Not Connected",
        "active_orders": 0,
        "auto_accept": False,
        "outlet_id": None,
        "rating": 4.9,
        "portal_url": "https://atlas.urbanpiper.com",
        "docs_url": "https://developer.urbanpiper.com"
    },
    {
        "id": "swiggy",
        "name": "Swiggy Direct Partner",
        "channel_type": "Direct Delivery Partner",
        "connected": False,
        "status": "Not Connected",
        "active_orders": 0,
        "auto_accept": False,
        "outlet_id": None,
        "rating": 4.6,
        "portal_url": "https://partner.swiggy.com",
        "docs_url": "https://partner.swiggy.com"
    },
    {
        "id": "zomato",
        "name": "Zomato Direct Merchant",
        "channel_type": "Direct Delivery Partner",
        "connected": False,
        "status": "Not Connected",
        "active_orders": 0,
        "auto_accept": False,
        "outlet_id": None,
        "rating": 4.7,
        "portal_url": "https://www.zomato.com/business",
        "docs_url": "https://www.zomato.com/business"
    },
    {
        "id": "ondc",
        "name": "ONDC Open Network (Beckn)",
        "channel_type": "National Open Commerce Network",
        "connected": False,
        "status": "Not Connected",
        "active_orders": 0,
        "auto_accept": False,
        "outlet_id": None,
        "rating": 4.5,
        "portal_url": "https://ondc.org",
        "docs_url": "https://ondc.org"
    },
]


# --- Per-business settings (settings table, keyed by org_id + key) ---
async def _get_setting(org_id: str, key: str) -> Optional[dict]:
    row = await db.fetch_one("SELECT value FROM settings WHERE org_id = ? AND key = ?;", [org_id, key])
    if row and row.get("value"):
        try:
            return json.loads(row["value"])
        except Exception:
            pass
    return None


async def _save_setting(org_id: str, key: str, value: dict, description: str) -> None:
    await db.execute(
        "INSERT INTO settings (org_id, key, value, description) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(org_id, key) DO UPDATE SET value = excluded.value;",
        [org_id, key, json.dumps(value), description],
    )


async def _get_aggregator_configs_from_db(org_id: str) -> dict:
    return await _get_setting(org_id, "AGGREGATOR_CONFIGS") or {}


async def _save_aggregator_configs_to_db(org_id: str, configs: dict):
    await _save_setting(org_id, "AGGREGATOR_CONFIGS", configs, "Online aggregator channel configurations")


async def _get_aggregator_orders_from_db(org_id: str) -> list:
    rows = await db.query("SELECT * FROM aggregator_orders WHERE org_id = ? ORDER BY received_at DESC LIMIT 100;", [org_id])
    orders = []
    for r in rows:
        items = json.loads(r["items_json"]) if r.get("items_json") else []
        rider = json.loads(r["rider_json"]) if r.get("rider_json") else None
        orders.append({
            "id": r["id"],
            "platform": r["platform"],
            "channel_color": r.get("channel_color", "bg-indigo-600 text-white"),
            "source": r.get("source", "swiggy"),
            "order_time": "Live",
            "customer_name": r.get("customer_name", "Online Customer"),
            "customer_phone": r.get("customer_phone", ""),
            "items": items,
            "subtotal": float(r.get("subtotal", 0)),
            "tax": float(r.get("tax", 0)),
            "total_amount": float(r.get("total_amount", 0)),
            "payment_status": r.get("payment_status", "Pre-paid"),
            "status": r.get("status", "NEW"),
            "rider": rider,
            "prep_time_mins": int(r.get("prep_time_mins", 20)),
            "cancel_reason": r.get("cancel_reason"),
            "received_at": r.get("received_at", now_utc_iso())
        })
    return orders


@app.get("/api/v1/aggregator/platforms")
async def get_platforms(user: UserProfile = Depends(require("ims:orders:view", "ims:pos:manage"))):
    configs = await _get_aggregator_configs_from_db(user.org_id)
    platforms = [dict(p) for p in _aggregator_platforms]
    for p in platforms:
        pid = p["id"]
        saved = configs.get(pid, {})
        p["connected"] = bool(saved.get("outlet_id"))
        p["status"] = saved.get("status", "Online" if p["connected"] else "Not Connected")
        p["outlet_id"] = saved.get("outlet_id")
        p["auto_accept"] = saved.get("auto_accept", False)
        
        active = await db.fetch_one(
            "SELECT count(*) as c FROM aggregator_orders WHERE org_id = ? AND (lower(platform) LIKE ? OR lower(source) = ?) AND status NOT IN ('DISPATCHED', 'CANCELLED');",
            [user.org_id, f"%{pid}%", pid]
        )
        p["active_orders"] = active["c"] if active else 0
    return platforms


@app.get("/api/v1/aggregator/config")
async def get_aggregator_configs(request: Request, user: UserProfile = Depends(require("ims:orders:view", "ims:pos:manage"))):
    base_url = str(request.base_url).rstrip("/")
    configs = []
    saved_configs = await _get_aggregator_configs_from_db(user.org_id)
    for p in _aggregator_platforms:
        pid = p["id"]
        saved = saved_configs.get(pid, {})
        webhook_url = f"{base_url}/api/v1/aggregator/webhook/{pid}/{user.org_id}"
        configs.append({
            "platform_id": pid,
            "name": p["name"],
            "channel_type": p["channel_type"],
            "connected": bool(saved.get("outlet_id")),
            "status": saved.get("status", "Online" if saved.get("outlet_id") else "Not Connected"),
            "outlet_id": saved.get("outlet_id"),
            "has_api_key": bool(saved.get("api_key")),
            "has_webhook_secret": bool(saved.get("webhook_secret")),
            "auto_accept": saved.get("auto_accept", False),
            "webhook_url": webhook_url,
            "portal_url": p["portal_url"],
            "docs_url": p["docs_url"]
        })
    return {
        "base_webhook_url": base_url,
        "channels": configs
    }


@app.post("/api/v1/aggregator/config/{platform_id}")
async def save_aggregator_config(platform_id: str, config: AggregatorChannelConfig, user: UserProfile = Depends(require("ims:pos:manage"))):
    pid = platform_id.lower()
    target_platform = next((p for p in _aggregator_platforms if p["id"] == pid), None)
    if not target_platform:
        raise HTTPException(status_code=404, detail=f"Platform '{platform_id}' not found")
    
    if not config.outlet_id or not config.outlet_id.strip():
        raise HTTPException(status_code=400, detail="Store/Outlet ID is mandatory to link channel")

    configs = await _get_aggregator_configs_from_db(user.org_id)
    import secrets
    webhook_secret = (config.webhook_secret or "").strip() or (configs.get(pid) or {}).get("webhook_secret") or secrets.token_hex(32)
    configs[pid] = {
        "outlet_id": config.outlet_id.strip(),
        "api_key": config.api_key.strip() if config.api_key else None,
        "api_username": config.api_username.strip() if config.api_username else None,
        "webhook_secret": webhook_secret,
        "auto_accept": config.auto_accept,
        "status": "Online",
        "connected_at": now_utc_iso()
    }
    await _save_aggregator_configs_to_db(user.org_id, configs)

    return {
        "success": True,
        "message": f"Successfully connected and activated {target_platform['name']} in database",
        # Shown here only: the platform (or middleware) must sign each webhook body with it.
        "webhook_secret": webhook_secret,
        "signature_header": "X-Zolexora-Signature: sha256=<hex HMAC-SHA256 of the raw body>",
        "platform": {
            **target_platform,
            "connected": True,
            "status": "Online",
            "outlet_id": config.outlet_id.strip(),
            "auto_accept": config.auto_accept
        }
    }


@app.delete("/api/v1/aggregator/config/{platform_id}")
async def disconnect_aggregator_config(platform_id: str, user: UserProfile = Depends(require("ims:pos:manage"))):
    pid = platform_id.lower()
    target_platform = next((p for p in _aggregator_platforms if p["id"] == pid), None)
    if not target_platform:
        raise HTTPException(status_code=404, detail=f"Platform '{platform_id}' not found")

    configs = await _get_aggregator_configs_from_db(user.org_id)
    configs.pop(pid, None)
    await _save_aggregator_configs_to_db(user.org_id, configs)

    return {
        "success": True,
        "message": f"Disconnected {target_platform['name']}"
    }


@app.post("/api/v1/aggregator/platforms/{platform_id}/toggle")
async def toggle_platform(platform_id: str, user: UserProfile = Depends(require("ims:pos:manage"))):
    pid = platform_id.lower()
    target_platform = next((p for p in _aggregator_platforms if p["id"] == pid), None)
    if not target_platform:
        raise HTTPException(status_code=404, detail="Platform not found")

    configs = await _get_aggregator_configs_from_db(user.org_id)
    cfg = configs.get(pid)
    if not cfg or not cfg.get("outlet_id"):
        raise HTTPException(status_code=400, detail="Cannot toggle status: Channel is not configured yet. Complete setup first.")

    new_status = "Paused" if cfg.get("status") == "Online" else "Online"
    cfg["status"] = new_status
    await _save_aggregator_configs_to_db(user.org_id, configs)

    return {"success": True, "platform": {**target_platform, "connected": True, "status": new_status, "outlet_id": cfg.get("outlet_id")}}


@app.get("/api/v1/aggregator/orders")
async def get_aggregator_orders(user: UserProfile = Depends(require("ims:orders:view"))):
    return await _get_aggregator_orders_from_db(user.org_id)


@app.delete("/api/v1/aggregator/orders")
async def clear_aggregator_orders(user: UserProfile = Depends(require("ims:pos:manage"))):
    await db.execute("DELETE FROM aggregator_orders WHERE org_id = ?;", [user.org_id])
    return {"success": True, "message": "All orders cleared from database"}


@app.post("/api/v1/aggregator/orders/{order_id}/status")
async def update_order_status(order_id: str, body: AggregatorStatusUpdate, user: UserProfile = Depends(require("ims:orders:manage"))):
    order = await db.fetch_one("SELECT * FROM aggregator_orders WHERE org_id = ? AND id = ?;", [user.org_id, order_id])
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    await db.execute(
        "UPDATE aggregator_orders SET status = ?, prep_time_mins = COALESCE(?, prep_time_mins), cancel_reason = COALESCE(?, cancel_reason), updated_at = ? WHERE org_id = ? AND id = ?;",
        [body.status, body.prep_time_mins, body.reason, now_utc_iso(), user.org_id, order_id]
    )
    return {"success": True, "order_id": order_id, "status": body.status}


# --- Production Webhook Receiver (Ingests Real Swiggy, Zomato, UrbanPiper & ONDC Orders) ---
@app.post("/api/v1/aggregator/webhook/{channel}/{org_id}")
async def receive_aggregator_webhook(channel: str, org_id: str, request: Request):
    channel = channel.lower()
    cfg = (await _get_aggregator_configs_from_db(org_id)).get(channel) or {}
    if not cfg.get("outlet_id"):
        raise HTTPException(status_code=404, detail="Channel not connected")
    raw = await request.body()
    given = request.headers.get("x-zolexora-signature", "").removeprefix("sha256=")
    expected = hmac.new((cfg.get("webhook_secret") or "").encode(), raw, hashlib.sha256).hexdigest()
    if not cfg.get("webhook_secret") or not hmac.compare_digest(expected, given):
        raise HTTPException(status_code=401, detail="Invalid signature")
    try:
        payload = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")

    # Map Channel Name & Color
    channel_display = {
        "swiggy": ("Swiggy", "bg-orange-500 text-white"),
        "zomato": ("Zomato", "bg-rose-600 text-white"),
        "dineout": ("Dineout", "bg-purple-600 text-white"),
        "ondc": ("ONDC", "bg-emerald-600 text-white"),
        "urbanpiper": ("UrbanPiper", "bg-blue-600 text-white")
    }.get(channel, (channel.capitalize(), "bg-indigo-600 text-white"))

    # Extract or generate unique order ID
    raw_id = payload.get("order_id") or payload.get("id") or str(payload.get("order", {}).get("id") or "")
    if not raw_id:
        import secrets
        raw_id = f"{channel[:2].upper()}-{secrets.randbelow(8999) + 1000}"

    # Extract customer
    customer = payload.get("customer", {})
    cust_name = customer.get("name") or payload.get("customer_name") or "Direct Online Customer"
    cust_phone = customer.get("phone") or payload.get("customer_phone") or "+91 94050 00000"

    # Extract items
    raw_items = payload.get("items") or payload.get("order", {}).get("items") or []
    parsed_items = []
    if raw_items:
        for it in raw_items:
            parsed_items.append({
                "name": it.get("name") or it.get("title") or "Item",
                "qty": int(it.get("quantity") or it.get("qty") or 1),
                "price": float(it.get("price") or it.get("rate") or 0.0),
                "notes": it.get("notes") or it.get("instructions")
            })
    else:
        parsed_items.append({
            "name": payload.get("item_name") or "Specialty Item",
            "qty": 1,
            "price": float(payload.get("amount") or 250.0)
        })

    subtotal = sum(item["price"] * item["qty"] for item in parsed_items)
    tax = round(subtotal * 0.05, 2)
    total_amount = round(payload.get("total_amount") or (subtotal + tax), 2)

    import secrets
    otp = str(secrets.randbelow(8999) + 1000)
    rider_info = {
        "name": payload.get("rider_name") or f"{channel_display[0]} Fleet Partner",
        "phone": payload.get("rider_phone") or "+91 97000 11223",
        "status": "Assigned (Arriving in 8 mins)",
        "otp": otp
    }
    prep_time = int(payload.get("prep_time_mins") or 20)
    pmt_status = payload.get("payment_status") or f"Pre-paid ({channel_display[0]})"

    # Insert into database table aggregator_orders
    await db.execute(
        """INSERT INTO aggregator_orders 
        (id, org_id, platform, channel_color, source, customer_name, customer_phone, items_json, subtotal, tax, total_amount, payment_status, status, rider_json, prep_time_mins, received_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, ?)
        ON CONFLICT(org_id, id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at;""",
        [
            raw_id, org_id, channel_display[0], channel_display[1], channel,
            cust_name, cust_phone, json.dumps(parsed_items),
            subtotal, tax, total_amount, pmt_status,
            json.dumps(rider_info), prep_time, now_utc_iso(), now_utc_iso()
        ]
    )

    return {
        "status": "ACK",
        "order_id": raw_id,
        "message": f"Order {raw_id} successfully persisted to Zolexora IMS database"
    }


@app.post("/api/v1/aggregator/test-webhook")
async def send_test_webhook_order(body: TestWebhookRequest, user: UserProfile = Depends(require("ims:pos:manage"))):
    """Allows organization owners to simulate real webhook arrival on their own account and save to DB."""
    import secrets
    order_code = f"{body.platform[:2].upper()}-{secrets.randbelow(8999) + 1000}"
    otp = str(secrets.randbelow(8999) + 1000)
    
    channel_display = {
        "Swiggy": ("Swiggy", "bg-orange-500 text-white"),
        "Zomato": ("Zomato", "bg-rose-600 text-white"),
        "Dineout": ("Dineout", "bg-purple-600 text-white"),
        "ONDC": ("ONDC", "bg-emerald-600 text-white"),
    }.get(body.platform, (body.platform, "bg-indigo-600 text-white"))

    subtotal = float(body.amount or 320.0)
    tax = round(subtotal * 0.05, 2)
    total_amount = round(subtotal + tax, 2)

    parsed_items = [
        {"name": body.item_name or "Artisan Cold Brew Special", "qty": 1, "price": subtotal, "notes": "Test Order from Owner Portal"}
    ]
    rider_info = {
        "name": f"{body.platform} Delivery Agent",
        "phone": "+91 97110 33445",
        "status": "Assigned - Arriving soon",
        "otp": otp
    }

    # Save test order into database
    await db.execute(
        """INSERT INTO aggregator_orders 
        (id, org_id, platform, channel_color, source, customer_name, customer_phone, items_json, subtotal, tax, total_amount, payment_status, status, rider_json, prep_time_mins, received_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, ?)
        ON CONFLICT(org_id, id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at;""",
        [
            order_code, user.org_id, channel_display[0], channel_display[1], body.platform.lower(),
            body.customer_name or "Live Test Customer", body.customer_phone or "+91 98765 43210",
            json.dumps(parsed_items), subtotal, tax, total_amount, f"Pre-paid ({channel_display[0]} Online)",
            json.dumps(rider_info), 15, now_utc_iso(), now_utc_iso()
        ]
    )

    return {
        "success": True,
        "order_id": order_code,
        "message": f"Test order {order_code} pushed and saved to database! Check POS terminal."
    }


@app.post("/api/v1/aggregator/dining-benefit/verify")
async def verify_dining_benefit(body: DiningBenefitVerify, user: UserProfile = Depends(require("ims:pos:sell"))):
    code = body.membership_code.strip().upper()
    bill = max(0.0, body.bill_amount)
    
    if "GOLD" in body.platform.upper() or "GOLD" in code:
        discount = round(min(bill * 0.15, 300.0), 2)
        return {
            "valid": True,
            "platform": "Zomato Gold",
            "benefit_title": "Zomato Gold 15% Dining Privilege",
            "discount_percent": 15,
            "discount_amount": discount,
            "max_cap": 300.0,
            "net_payable": round(bill - discount, 2),
            "member_name": "Verified Gold Member",
            "code": code
        }
    elif "DINEOUT" in body.platform.upper() or "DINEOUT" in code or "SWIGGY" in code:
        discount = round(min(bill * 0.20, 400.0), 2)
        return {
            "valid": True,
            "platform": "Swiggy Dineout",
            "benefit_title": "Swiggy Dineout Pay 20% Off",
            "discount_percent": 20,
            "discount_amount": discount,
            "max_cap": 400.0,
            "net_payable": round(bill - discount, 2),
            "member_name": "Dineout Gourmet Member",
            "code": code
        }
    elif "MAGIC" in code:
        discount = round(min(bill * 0.10, 150.0), 2)
        return {
            "valid": True,
            "platform": "Magicpin",
            "benefit_title": "Magicpin Voucher 10% Off",
            "discount_percent": 10,
            "discount_amount": discount,
            "max_cap": 150.0,
            "net_payable": round(bill - discount, 2),
            "member_name": "Magicpin User",
            "code": code
        }
    
    return {
        "valid": False,
        "message": f"Invalid or expired membership code: '{body.membership_code}'"
    }


# --- Database-Backed Payment Handles, Terminal Settings & Customers ---
async def _get_payment_handle_from_db(user: UserProfile) -> dict:
    """This business's payment settings. A new business starts with none (no platform keys or UPI handle)."""
    cfg = await _get_setting(user.org_id, "PAYMENT_HANDLE_CONFIG")
    if cfg:  # keys saved by older versions are never used or shown
        return {k: v for k, v in cfg.items() if k not in GATEWAY_KEY_FIELDS}
    return {
        "upi_handle": "",
        "merchant_name": user.org_name,
        "merchant_category_code": "5812",
        "payment_gateway": "upi_qr",
        "soundbox_enabled": True,
        "auto_settle": True,
    }


async def _save_payment_handle_to_db(user: UserProfile, config: dict):
    await _save_setting(user.org_id, "PAYMENT_HANDLE_CONFIG", config, "Payment handle and gateway settings")


GATEWAY_KEY_FIELDS = ("razorpay_key_id", "razorpay_key_secret", "razorpay_webhook_secret",
                      "cashfree_app_id", "cashfree_secret_key", "cashfree_env")
gateway_log = logging.getLogger("zolexora.ims.gateways")
REFRESH_MARGIN = timedelta(minutes=10)
CONNECT_STATE_TTL = timedelta(hours=1)
_refresh_locks: Dict[str, asyncio.Lock] = {}


def _expiry(expires_in: Optional[int]) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=expires_in or 3600)).isoformat()


async def _fresh_tokens(org_id: str, provider: str) -> Optional[dict]:
    """The connection's tokens, refreshed first when the access token expires within 10 minutes. One refresh
    at a time per connection: the provider invalidates the old refresh token the moment it issues a new one."""
    async with _refresh_locks.setdefault(f"{org_id}:{provider}", asyncio.Lock()):
        row = await db.fetch_one("SELECT tokens, expires_at FROM gateway_connections WHERE org_id = ? AND provider = ?;", [org_id, provider])
        if not row:
            return None
        tokens = unseal(row["tokens"], org_id, provider)
        if datetime.fromisoformat(row["expires_at"]) - datetime.now(timezone.utc) > REFRESH_MARGIN:
            return tokens
        try:
            tokens = await PROVIDERS[provider].refresh(tokens)
        except ConnectionRejected:
            await db.execute("DELETE FROM gateway_connections WHERE org_id = ? AND provider = ?;", [org_id, provider])
            gateway_log.warning("%s refused to refresh %s's connection; removed, the business must connect again", provider, org_id)
            return None
        await db.execute(
            "UPDATE gateway_connections SET tokens = ?, expires_at = ?, account_id = COALESCE(?, account_id) WHERE org_id = ? AND provider = ?;",
            [seal(tokens, org_id, provider), _expiry(tokens.get("expires_in")), tokens.get("account_id"), org_id, provider])
        return tokens


async def _gateway_credentials(org_id: str) -> dict:
    """Razorpay/Cashfree access for this business, from its connected accounts (gateways.py). Businesses never
    paste API keys into IMS: both providers require platforms to use their partner OAuth."""
    creds: dict = {}
    for provider, p in PROVIDERS.items():
        if not p.available():
            continue
        try:
            tokens = await _fresh_tokens(org_id, provider)
        except Exception as e:  # provider down, or tokens unreadable (IMS_ENCRYPTION_KEY changed)
            gateway_log.warning("%s connection of %s unusable: %s", provider, org_id, getattr(e, "message", e))
            continue
        if tokens:
            creds.update(p.engine_config(tokens))
    return creds


async def _payment_engine(user: UserProfile) -> PaymentEngine:
    return PaymentEngine({**await _get_payment_handle_from_db(user), **await _gateway_credentials(user.org_id)})


async def _get_terminal_settings_from_db(user: UserProfile) -> dict:
    return await _get_setting(user.org_id, "TERMINAL_SETTINGS") or {
        "printer_interface": "network",
        "printer_ip": "",
        "printer_port": "9100",
        "paper_width": "80mm",
        "auto_cut_paper": True,
        "drawer_kick_on_cash": True,
        "kot_printer_ip": "",
        "auto_print_kot_on_hold": True,
        "large_token_font": True,
        "store_legal_name": user.org_name,
        "gstin": "",
        "store_address": "",
        "phone_on_receipt": "",
        "receipt_footer": "Thank you! Visit again.",
        "service_charge_percent": 0.0,
        "soundbox_enabled": True,
    }


async def _save_terminal_settings_to_db(user: UserProfile, settings: dict):
    await _save_setting(user.org_id, "TERMINAL_SETTINGS", settings, "Printers, tax details and receipt styling")


@app.get("/api/v1/payment/handle")
async def get_payment_handle(user: UserProfile = Depends(require("ims:pos:sell", "ims:payments:manage"))):
    """Returns active merchant payment handle and accepted payment rails from database."""
    return await _get_payment_handle_from_db(user)


@app.post("/api/v1/payment/handle")
async def update_payment_handle(config: PaymentHandleConfig, user: UserProfile = Depends(require("ims:payments:manage"))):
    """Updates and persists the organization merchant payment handle and gateway settings in database."""
    handle = config.upi_handle.strip().lower()
    if "@" not in handle or len(handle) < 5:
        raise HTTPException(
            status_code=400,
            detail="Invalid UPI VPA handle format. Must be in the format 'username@bank' (e.g. merchant@icici, store@okhdfcbank)."
        )

    if config.payment_gateway in PROVIDERS and not await db.fetch_one(
            "SELECT 1 FROM gateway_connections WHERE org_id = ? AND provider = ?;", [user.org_id, config.payment_gateway]):
        raise HTTPException(status_code=400, detail=f"Connect {PROVIDERS[config.payment_gateway].name} first (Command Panel → Payments).")
    updated = {
        "upi_handle": handle,
        "merchant_name": config.merchant_name.strip(),
        "merchant_category_code": config.merchant_category_code.strip(),
        "payment_gateway": config.payment_gateway,
        "stripe_publishable_key": config.stripe_publishable_key.strip() if config.stripe_publishable_key else None,
        "edc_terminal_id": config.edc_terminal_id.strip() if config.edc_terminal_id else None,
        "soundbox_enabled": config.soundbox_enabled,
        "auto_settle": config.auto_settle,
        "updated_at": now_utc_iso()
    }

    await _save_payment_handle_to_db(user, updated)

    return {
        "success": True,
        "message": "Payment settings saved for this business",
        "config": await get_payment_handle(user)
    }


# --- Terminal Hardware & Store Customization Endpoints ---
@app.get("/api/v1/settings/terminal")
async def get_terminal_settings(user: UserProfile = Depends(require("ims:pos:sell", "ims:pos:manage"))):
    """Returns counter thermal printers, KOT routing, and invoice styling from database."""
    return await _get_terminal_settings_from_db(user)


@app.post("/api/v1/settings/terminal")
async def update_terminal_settings(body: TerminalSettingsConfig, user: UserProfile = Depends(require("ims:pos:manage"))):
    """Persists counter thermal printers, KOT routing, and invoice styling into database."""
    data = body.dict()
    data["updated_at"] = now_utc_iso()
    await _save_terminal_settings_to_db(user, data)
    return {
        "success": True,
        "message": "Terminal and store settings successfully saved to database",
        "settings": data
    }


# --- CRM Customers Endpoints ---
@app.get("/api/v1/customers")
async def get_all_customers(user: UserProfile = Depends(require("ims:customers:manage", "ims:pos:sell"))):
    """Returns all customer profiles and loyalty tiers from database."""
    return await db.query("SELECT * FROM customers WHERE org_id = ? ORDER BY total_spend DESC, loyalty_points DESC;", [user.org_id])


@app.get("/api/v1/customers/{phone}")
async def get_customer_by_phone(phone: str, user: UserProfile = Depends(require("ims:customers:manage", "ims:pos:sell"))):
    """Fetches customer CRM profile and loyalty points by mobile number from database."""
    cleaned = "".join(ch for ch in phone if ch.isdigit() or ch == "+")
    row = await db.fetch_one(
        "SELECT * FROM customers WHERE org_id = ? AND (phone = ? OR phone LIKE ?);",
        [user.org_id, cleaned, f"%{cleaned[-10:]}%"]
    )
    if not row:
        raise HTTPException(status_code=404, detail="Customer not found in database")
    return row


@app.post("/api/v1/customers")
async def upsert_customer(cust: CustomerModel, user: UserProfile = Depends(require("ims:customers:manage", "ims:pos:sell"))):
    """Creates or updates customer profile and loyalty points in database."""
    now = now_utc_iso()
    await db.execute(
        """INSERT INTO customers 
        (phone, org_id, name, email, tier, loyalty_points, total_orders, total_spend, created_at, last_visit)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(org_id, phone) DO UPDATE SET 
            name = excluded.name, 
            email = COALESCE(excluded.email, customers.email),
            tier = excluded.tier,
            loyalty_points = excluded.loyalty_points,
            total_orders = customers.total_orders + 1,
            total_spend = customers.total_spend + excluded.total_spend,
            last_visit = excluded.last_visit;""",
        [
            cust.phone, user.org_id, cust.name, cust.email, cust.tier or "Silver",
            cust.loyalty_points or 0, cust.total_orders or 1,
            cust.total_spend or 0.0, now, now
        ]
    )
    return await db.fetch_one("SELECT * FROM customers WHERE org_id = ? AND phone = ?;", [user.org_id, cust.phone])


# --- POS Tables Endpoints ---
@app.get("/api/v1/tables")
async def get_pos_tables(user: UserProfile = Depends(require("ims:pos:sell"))):
    """Returns all restaurant/cafe dining tables and their current status from database."""
    return await db.query("SELECT * FROM pos_tables WHERE org_id = ? ORDER BY number ASC;", [user.org_id])


@app.post("/api/v1/tables")
async def upsert_pos_table(body: PosTableModel, user: UserProfile = Depends(require("ims:pos:sell", "ims:pos:manage"))):
    """Creates or updates a dining table in the database."""
    now = now_utc_iso()
    await db.execute(
        """INSERT INTO pos_tables 
        (id, org_id, number, section, capacity, status, current_bill, waiter, token, items_count, seated_since, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(org_id, id) DO UPDATE SET
            number = excluded.number,
            section = excluded.section,
            capacity = excluded.capacity,
            status = excluded.status,
            current_bill = excluded.current_bill,
            waiter = excluded.waiter,
            token = excluded.token,
            items_count = excluded.items_count,
            seated_since = excluded.seated_since,
            updated_at = excluded.updated_at;""",
        [
            body.id, user.org_id, body.number, body.section, body.capacity, body.status,
            body.current_bill or 0.0, body.waiter, body.token,
            body.items_count or 0, body.seated_since, now
        ]
    )
    return await db.fetch_one("SELECT * FROM pos_tables WHERE org_id = ? AND id = ?;", [user.org_id, body.id])


@app.post("/api/v1/tables/{table_id}/status")
async def update_pos_table_status(table_id: str, payload: Dict[str, Any], user: UserProfile = Depends(require("ims:pos:sell"))):
    """Updates table status (Vacant, Occupied, Billed, Reserved) and running bill."""
    status = payload.get("status", "Vacant")
    current_bill = payload.get("current_bill", 0.0 if status == "Vacant" else None)
    token = payload.get("token") if status != "Vacant" else None
    items_count = payload.get("items_count", 0 if status == "Vacant" else None)
    seated_since = payload.get("seated_since") if status != "Vacant" else None
    now = now_utc_iso()

    await db.execute(
        """UPDATE pos_tables SET 
            status = ?,
            current_bill = COALESCE(?, current_bill),
            token = ?,
            items_count = COALESCE(?, items_count),
            seated_since = COALESCE(?, seated_since),
            updated_at = ?
        WHERE org_id = ? AND id = ?;""",
        [status, current_bill, token, items_count, seated_since, now, user.org_id, table_id]
    )
    return await db.fetch_one("SELECT * FROM pos_tables WHERE org_id = ? AND id = ?;", [user.org_id, table_id])


# --- POS Cash Drawer Endpoints ---
@app.get("/api/v1/cash-drawer/logs")
async def get_cash_drawer_logs(user: UserProfile = Depends(require("ims:cash:manage"))):
    """Returns shift cash drawer transaction logs from database."""
    return await db.query("SELECT * FROM cash_drawer_logs WHERE org_id = ? ORDER BY created_at DESC LIMIT 100;", [user.org_id])


@app.post("/api/v1/cash-drawer/logs")
async def add_cash_drawer_log(body: CashDrawerLogModel, user: UserProfile = Depends(require("ims:cash:manage"))):
    """Inserts a pay-in, pay-out, cash-drop, or cash transaction into database."""
    import secrets
    now = now_utc_iso()
    log_id = body.id or f"cd_{secrets.token_hex(4)}"
    ts = body.timestamp or now[11:16]
    await db.execute(
        """INSERT INTO cash_drawer_logs (id, org_id, timestamp, type, amount, reason, cashier, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?);""",
        [log_id, user.org_id, ts, body.type, body.amount, body.reason, body.cashier, now]
    )
    return await db.fetch_one("SELECT * FROM cash_drawer_logs WHERE org_id = ? AND id = ?;", [user.org_id, log_id])


@app.post("/api/v1/cash-drawer/close-shift")
async def close_cash_drawer_shift(payload: Dict[str, Any], user: UserProfile = Depends(require("ims:cash:manage"))):
    """Records end-of-shift cash drawer reconciliation into database."""
    import secrets
    now = now_utc_iso()
    counted = float(payload.get("counted_cash", 0.0))
    expected = float(payload.get("expected_cash", 0.0))
    cashier = payload.get("cashier", "Shift Cashier")
    discrepancy = round(counted - expected, 2)
    
    log_id = f"shift_close_{secrets.token_hex(4)}"
    reason = f"Shift Closed: Counted ₹{counted:.2f}, Expected ₹{expected:.2f} (Diff: ₹{discrepancy:.2f})"
    
    await db.execute(
        """INSERT INTO cash_drawer_logs (id, org_id, timestamp, type, amount, reason, cashier, created_at)
        VALUES (?, ?, ?, 'Shift Close', ?, ?, ?, ?);""",
        [log_id, user.org_id, now[11:16], discrepancy, reason, cashier, now]
    )
    return {
        "success": True,
        "message": "Shift successfully closed and persisted to database",
        "counted_cash": counted,
        "expected_cash": expected,
        "discrepancy": discrepancy,
        "closed_at": now
    }


# --- POS Sales Analytics & Reports Endpoints ---
@app.get("/api/v1/reports/sales")
async def get_sales_reports(range: str = "Today", user: UserProfile = Depends(require("ims:reports:view"))):
    """Computes real sales analytics directly from the selling_point_sales database table."""
    if range == "Today":
        date_cond = "date = date('now')"
    elif range == "Yesterday":
        date_cond = "date = date('now', '-1 day')"
    elif range == "This Week":
        date_cond = "date >= date('now', '-7 days')"
    elif range == "This Month":
        date_cond = "date >= date('now', 'start of month')"
    else:
        date_cond = "1=1"

    rows = await db.query(f"SELECT * FROM selling_point_sales WHERE org_id = ? AND {date_cond};", [user.org_id])

    gross_sales = sum(r.get("total_amount", 0.0) for r in rows)
    taxes = sum(
        round(r.get("total_amount", 0.0) * (r.get("tax_percent", 0.0) / (100.0 + r.get("tax_percent", 0.0))), 2)
        if r.get("tax_percent", 0.0) > 0 else 0.0
        for r in rows
    )
    discounts = 0.0
    net_sales = max(0.0, round(gross_sales - taxes, 2))
    
    unique_bills = set(r.get("bill_no") for r in rows if r.get("bill_no"))
    order_count = len(unique_bills) or len(rows)
    avg_ticket = round(gross_sales / order_count, 2) if order_count > 0 else 0.0

    tenders_dict: Dict[str, float] = {}
    for r in rows:
        m = r.get("payment_mode") or "Cash"
        tenders_dict[m] = tenders_dict.get(m, 0.0) + r.get("total_amount", 0.0)
    
    tender_configs = {
        "UPI": {"label": "UPI / Dynamic QR", "color": "text-cyan-400", "bg": "bg-cyan-500"},
        "Cash": {"label": "Cash", "color": "text-emerald-400", "bg": "bg-emerald-500"},
        "Card": {"label": "Credit / Debit Card", "color": "text-indigo-400", "bg": "bg-indigo-500"},
        "Credit Card": {"label": "Credit / Debit Card", "color": "text-indigo-400", "bg": "bg-indigo-500"},
    }
    tenders = []
    for mode, amt in tenders_dict.items():
        cfg = tender_configs.get(mode, {"label": mode, "color": "text-sky-400", "bg": "bg-sky-500"})
        pct = round((amt / gross_sales * 100.0), 1) if gross_sales > 0 else 0.0
        count = sum(1 for r in rows if r.get("payment_mode") == mode)
        tenders.append({
            "mode": cfg["label"],
            "amount": round(amt, 2),
            "count": count,
            "percent": pct,
            "color": cfg["color"],
            "bg": cfg["bg"]
        })

    cat_dict: Dict[str, Dict[str, float]] = {}
    for r in rows:
        c = r.get("category") or "General"
        if c not in cat_dict:
            cat_dict[c] = {"revenue": 0.0, "qty": 0.0}
        cat_dict[c]["revenue"] += r.get("total_amount", 0.0)
        cat_dict[c]["qty"] += r.get("quantity", 0.0)
    
    categories = []
    for c, stats in cat_dict.items():
        share = round((stats["revenue"] / gross_sales * 100.0), 1) if gross_sales > 0 else 0.0
        categories.append({
            "name": c,
            "revenue": round(stats["revenue"], 2),
            "qty": int(stats["qty"]),
            "share": share
        })
    categories.sort(key=lambda x: x["revenue"], reverse=True)

    item_dict: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        iname = r.get("item_name") or r.get("item_code") or "Item"
        icat = r.get("category") or "General"
        if iname not in item_dict:
            item_dict[iname] = {"name": iname, "category": icat, "qty": 0, "revenue": 0.0}
        item_dict[iname]["qty"] += int(r.get("quantity", 0))
        item_dict[iname]["revenue"] += r.get("total_amount", 0.0)
    
    top_items = sorted(item_dict.values(), key=lambda x: x["revenue"], reverse=True)
    for idx, itm in enumerate(top_items, 1):
        itm["rank"] = idx
        itm["revenue"] = round(itm["revenue"], 2)

    hourly_buckets: Dict[int, Dict[str, Any]] = {}
    for r in rows:
        ts = str(r.get("timestamp") or "")
        try:
            hr = datetime.fromisoformat(ts.replace("Z", "+00:00")).hour
        except ValueError:
            hr = 0
        slot = (hr // 2) * 2
        if slot not in hourly_buckets:
            hourly_buckets[slot] = {"sales": 0.0, "bills": set(), "rows": 0}
        hourly_buckets[slot]["sales"] += r.get("total_amount", 0.0)
        if r.get("bill_no"):
            hourly_buckets[slot]["bills"].add(r["bill_no"])
        hourly_buckets[slot]["rows"] += 1

    def _slot_label(h: int) -> str:
        fmt = lambda x: f"{12 if x % 12 == 0 else x % 12:02d} {'AM' if x < 12 or x == 24 else 'PM'}"
        return f"{fmt(h)} - {fmt(h + 2)}"

    hourly = [
        {
            "hour": _slot_label(slot),
            "sales": round(b["sales"], 2),
            "orders": len(b["bills"]) or b["rows"],
        }
        for slot, b in sorted(hourly_buckets.items())
    ]

    return {
        "grossSales": round(gross_sales, 2),
        "netSales": round(net_sales, 2),
        "discounts": discounts,
        "taxes": round(taxes, 2),
        "orderCount": order_count,
        "avgTicket": avg_ticket,
        "tenders": tenders,
        "categories": categories,
        "topItems": top_items[:10],
        "hourly": hourly,
    }


@app.post("/api/v1/payment/generate-dynamic-qr")
async def generate_dynamic_upi_qr(body: GenerateDynamicQrRequest, user: UserProfile = Depends(require("ims:pos:sell"))):
    """Generates an NPCI-compliant dynamic UPI payment URL, high-res QR code, and app intent links."""
    handle_config = await _get_payment_handle_from_db(user)
    handle = handle_config.get("upi_handle")
    if not handle:
        raise HTTPException(status_code=400, detail="Set up this business's UPI handle first (Command Panel → Payments).")
    merchant_name = handle_config.get("merchant_name") or user.org_name
    mcc = handle_config.get("merchant_category_code", "5812")
    amount = max(0.01, round(body.amount, 2))
    bill_no = body.bill_no.strip()

    import urllib.parse
    encoded_name = urllib.parse.quote(merchant_name)
    encoded_note = urllib.parse.quote(f"Bill {bill_no}")
    
    upi_intent_url = f"upi://pay?pa={handle}&pn={encoded_name}&mc={mcc}&am={amount:.2f}&cu=INR&tn={encoded_note}"
    
    # Deep links for common UPI apps
    gpay_url = f"gpay://upi/pay?pa={handle}&pn={encoded_name}&am={amount:.2f}&cu=INR&tn={encoded_note}"
    phonepe_url = f"phonepe://upi/pay?pa={handle}&pn={encoded_name}&am={amount:.2f}&cu=INR&tn={encoded_note}"
    paytm_url = f"paytmmp://pay?pa={handle}&pn={encoded_name}&am={amount:.2f}&cu=INR&tn={encoded_note}"

    qr_img_url = segno.make(upi_intent_url, error="m").svg_data_uri(scale=6, border=2, dark="#0a0c16")

    return {
        "bill_no": bill_no,
        "amount": amount,
        "currency": "INR",
        "upi_handle": handle,
        "merchant_name": merchant_name,
        "upi_intent_url": upi_intent_url,
        "qr_code_url": qr_img_url,
        "app_intents": {
            "google_pay": gpay_url,
            "phonepe": phonepe_url,
            "paytm": paytm_url,
            "bhim_upi": upi_intent_url
        }
    }


# --- Payments: a bill is paid only through the payments table ---
async def _payment_row(org_id: str, order_id: str, gateway: str) -> dict:
    row = await db.fetch_one("SELECT * FROM payments WHERE org_id = ? AND id = ? AND gateway = ?;", [org_id, order_id, gateway])
    if not row:
        raise HTTPException(status_code=404, detail="Payment order not found")
    return row


async def _record_order(user: UserProfile, order_id: str, gateway: str, bill_no: str, amount: float) -> None:
    now = now_utc_iso()
    await db.execute(
        "INSERT INTO payments (org_id, id, gateway, bill_no, amount, status, created_by, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, 'CREATED', ?, ?, ?);",
        [user.org_id, order_id, gateway, bill_no, round(amount, 2), user.id, now, now],
    )


async def _mark_paid(org_id: str, order_id: str, gateway_payment_id: Optional[str]) -> None:
    await db.execute(
        "UPDATE payments SET status = 'PAID', gateway_payment_id = COALESCE(?, gateway_payment_id), updated_at = ? "
        "WHERE org_id = ? AND id = ?;",
        [gateway_payment_id, now_utc_iso(), org_id, order_id],
    )


def _paid_response(row: dict, payment_id: Optional[str]) -> dict:
    return {"success": True, "settled": True, "order_id": row["id"], "bill_no": row["bill_no"], "amount": row["amount"], "payment_id": payment_id}


def _gateway_error(e: PaymentError) -> HTTPException:
    return HTTPException(status_code=e.status, detail=e.message)


@app.post("/api/v1/payment/verify")
async def verify_payment_settlement(body: PaymentVerifyRequest, user: UserProfile = Depends(require("ims:pos:sell"))):
    """Records a cashier's confirmation of a direct UPI transfer by its UTR. Not a bank check: the
    response says so, and one UTR can settle only one bill."""
    ref = "".join(ch for ch in body.transaction_ref if ch.isalnum()).upper()
    if not 6 <= len(ref) <= 35:
        raise HTTPException(status_code=400, detail="Enter the UPI transaction reference (UTR) from your bank app.")
    if await db.fetch_one("SELECT id FROM payments WHERE org_id = ? AND gateway = 'upi_manual' AND reference = ?;", [user.org_id, ref]):
        raise HTTPException(status_code=409, detail="This UTR is already recorded against another bill.")
    now = now_utc_iso()
    payment_id = generate_id("UPI")
    await db.execute(
        "INSERT INTO payments (org_id, id, gateway, bill_no, amount, status, reference, created_by, created_at, updated_at) "
        "VALUES (?, ?, 'upi_manual', ?, ?, 'MANUAL', ?, ?, ?, ?);",
        [user.org_id, payment_id, body.bill_no, round(body.amount, 2), ref, user.id, now, now],
    )
    return {
        "success": True,
        "settled": False,
        "confirmed_manually": True,
        "payment_id": payment_id,
        "bill_no": body.bill_no,
        "amount": round(body.amount, 2),
        "transaction_ref": ref,
        "confirmed_by": user.name,
    }


# --- Razorpay ---
@app.post("/api/v1/payment/razorpay/create-order")
async def create_razorpay_order_endpoint(body: RazorpayOrderRequest, user: UserProfile = Depends(require("ims:pos:sell"))):
    if body.amount <= 0:
        raise HTTPException(status_code=400, detail="Amount must be more than zero")
    try:
        order = await (await _payment_engine(user)).create_razorpay_order(body)
    except PaymentError as e:
        raise _gateway_error(e)
    await _record_order(user, order["order_id"], "razorpay", body.bill_no, body.amount)
    return {"success": True, "gateway": "Razorpay", "amount": round(body.amount, 2), "currency": "INR", **order}


@app.post("/api/v1/payment/razorpay/verify-payment")
async def verify_razorpay_payment_endpoint(body: RazorpayVerifyRequest, user: UserProfile = Depends(require("ims:pos:sell"))):
    row = await _payment_row(user.org_id, body.razorpay_order_id, "razorpay")
    try:
        ok = (await _payment_engine(user)).razorpay_signature_ok(body)
    except PaymentError as e:
        raise _gateway_error(e)
    if not ok:
        raise HTTPException(status_code=400, detail="Payment signature does not match; not marked paid.")
    await _mark_paid(user.org_id, row["id"], body.razorpay_payment_id)
    return _paid_response(row, body.razorpay_payment_id)


async def _gateway_order(gateway: str, order_id: Optional[str]) -> Optional[dict]:
    """The payment order a webhook is about; gateway order ids are unique, so this also finds the business."""
    return await db.fetch_one("SELECT * FROM payments WHERE gateway = ? AND id = ?;", [gateway, order_id or ""])


async def _drop_connection(provider: str, account_id: Optional[str]) -> None:
    """The business removed IMS's access on the provider's side."""
    if account_id:
        await db.execute("DELETE FROM gateway_connections WHERE provider = ? AND account_id = ?;", [provider, str(account_id)])


@app.post("/api/v1/payment/razorpay/webhook")
async def razorpay_webhook(request: Request):
    """Razorpay → IMS, for every connected business: the partner app's webhook, signed with
    IMS_RAZORPAY_WEBHOOK_SECRET. VERIFY against the sandbox: event names and payload of partner webhooks."""
    raw = await request.body()
    if not razorpay_webhook_ok(os.getenv("IMS_RAZORPAY_WEBHOOK_SECRET", ""), raw, request.headers.get("x-razorpay-signature", "")):
        raise HTTPException(status_code=401, detail="Invalid signature")
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")
    if payload.get("event") in ("payment.captured", "order.paid"):
        entity = ((payload.get("payload") or {}).get("payment") or {}).get("entity") or {}
        row = await _gateway_order("razorpay", entity.get("order_id"))
        if row and int(entity.get("amount") or 0) == to_paise(row["amount"]):
            await _mark_paid(row["org_id"], row["id"], entity.get("id"))
    elif payload.get("event") == "account.app.authorization_revoked":
        await _drop_connection("razorpay", payload.get("account_id"))
    return {"status": "ok"}


# --- Cashfree ---
@app.post("/api/v1/payment/cashfree/create-order")
async def create_cashfree_order_endpoint(body: CashfreeOrderRequest, user: UserProfile = Depends(require("ims:pos:sell", "ims:payments:manage"))):
    if body.amount <= 0:
        raise HTTPException(status_code=400, detail="Amount must be more than zero")
    order_id = generate_id("CF")
    try:
        order = await (await _payment_engine(user)).create_cashfree_order(order_id, body)
    except PaymentError as e:
        raise _gateway_error(e)
    await _record_order(user, order["order_id"], "cashfree", body.bill_no, body.amount)
    return {"success": True, "gateway": "Cashfree", "amount": round(body.amount, 2), **order}


@app.post("/api/v1/payment/cashfree/verify-payment")
async def verify_cashfree_payment_endpoint(body: CashfreeVerifyRequest, user: UserProfile = Depends(require("ims:pos:sell", "ims:payments:manage"))):
    """Asks Cashfree for the order; paid only if Cashfree says PAID for the amount we recorded."""
    row = await _payment_row(user.org_id, body.order_id, "cashfree")
    if row["status"] == "PAID":
        return _paid_response(row, row.get("gateway_payment_id"))
    try:
        order = await (await _payment_engine(user)).get_cashfree_order(row["id"])
    except PaymentError as e:
        raise _gateway_error(e)
    if order.get("order_status") == "PAID" and to_paise(float(order.get("order_amount") or 0)) == to_paise(row["amount"]):
        await _mark_paid(user.org_id, row["id"], order.get("cf_order_id"))
        return _paid_response(row, order.get("cf_order_id"))
    return {"success": False, "settled": False, "order_id": row["id"], "order_status": order.get("order_status")}


@app.post("/api/v1/payment/cashfree/webhook")
async def cashfree_webhook(request: Request):
    """Cashfree → IMS, for every connected business, signed with the partner API key.
    VERIFY against the sandbox: signature scheme for partner webhooks and where merchant.unlinked puts the merchant id."""
    raw = await request.body()
    if not cashfree_webhook_ok(os.getenv("IMS_CASHFREE_PARTNER_API_KEY", ""), request.headers.get("x-webhook-timestamp", ""), raw, request.headers.get("x-webhook-signature", "")):
        raise HTTPException(status_code=401, detail="Invalid signature")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")
    data = body.get("data") or {}
    order, payment = data.get("order") or {}, data.get("payment") or {}
    if payment.get("payment_status") == "SUCCESS":
        row = await _gateway_order("cashfree", order.get("order_id"))
        if row and to_paise(float(order.get("order_amount") or 0)) == to_paise(row["amount"]):
            await _mark_paid(row["org_id"], row["id"], str(payment.get("cf_payment_id") or "") or None)
    elif str(body.get("type") or body.get("event") or "").lower() in ("merchant.unlinked", "merchant_unlinked"):
        await _drop_connection("cashfree", data.get("merchant_id") or body.get("merchant_id"))
    return {"status": "ok"}


# --- Gateway connections: a business connects its own Razorpay/Cashfree account (gateways.py) ---
def _provider(provider: str):
    p = PROVIDERS.get(provider)
    if not p:
        raise HTTPException(status_code=404, detail="Unknown payment provider")
    return p


@app.get("/api/v1/payment/connections")
async def list_gateway_connections(user: UserProfile = Depends(require("ims:pos:sell", "ims:payments:manage"))):
    """Which providers IMS offers (Zolexora is an approved partner) and which this business has connected."""
    rows = {r["provider"]: r for r in await db.query(
        "SELECT provider, account_id, connected_at FROM gateway_connections WHERE org_id = ?;", [user.org_id])}
    return [{"provider": k, "name": p.name, "available": p.available(), "connected": k in rows,
             "account_id": (rows.get(k) or {}).get("account_id"), "connected_at": (rows.get(k) or {}).get("connected_at")}
            for k, p in PROVIDERS.items()]


@app.post("/api/v1/payment/connections/{provider}/start")
async def start_gateway_connection(provider: str, user: UserProfile = Depends(require("ims:payments:manage"))):
    """The provider's own sign-in and consent page; the business approves IMS there."""
    p = _provider(provider)
    if not p.available():
        raise HTTPException(status_code=400, detail=f"{p.name} is not available yet: Zolexora is not an approved {p.name} partner.")
    state = secrets.token_hex(16)
    await db.execute("DELETE FROM gateway_connect_states WHERE created_at < ?;", [(datetime.now(timezone.utc) - CONNECT_STATE_TTL).isoformat()])
    await db.execute("INSERT INTO gateway_connect_states (state, org_id, provider, member_id, created_at) VALUES (?, ?, ?, ?, ?);",
                     [state, user.org_id, provider, user.id, now_utc_iso()])
    try:
        return {"url": await p.authorize_url(state)}
    except PaymentError as e:
        raise _gateway_error(e)


@app.get("/api/v1/payment/connections/{provider}/callback")
async def gateway_connection_callback(provider: str, request: Request):
    """The provider sends the browser back here after the business approves or declines."""
    p = _provider(provider)
    params = dict(request.query_params)
    back = f"{public_url()}/cmd-panal/payments?"
    fail = lambda msg: RedirectResponse(back + urlencode({"connect_error": msg}), status_code=302)
    row = await db.fetch_one("SELECT * FROM gateway_connect_states WHERE state = ? AND provider = ?;", [params.get("state", ""), provider])
    if row:
        await db.execute("DELETE FROM gateway_connect_states WHERE state = ?;", [row["state"]])  # one use only
    if not row or datetime.fromisoformat(row["created_at"]) < datetime.now(timezone.utc) - CONNECT_STATE_TTL:
        return fail(f"This {p.name} connect link has expired. Start again.")
    if params.get("error") or not params.get("code"):
        return fail(f"{p.name} was not connected: {params.get('error_description') or params.get('error') or 'not approved'}.")
    try:
        tokens = await p.exchange(params["code"], params)
    except PaymentError as e:
        return fail(e.message)
    org_id = row["org_id"]
    await db.execute(
        "INSERT INTO gateway_connections (org_id, provider, account_id, tokens, expires_at, connected_by, connected_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(org_id, provider) DO UPDATE SET account_id = excluded.account_id, "
        "tokens = excluded.tokens, expires_at = excluded.expires_at, connected_by = excluded.connected_by, connected_at = excluded.connected_at;",
        [org_id, provider, tokens.get("account_id"), seal(tokens, org_id, provider), _expiry(tokens.get("expires_in")), row["member_id"], now_utc_iso()])
    return RedirectResponse(back + urlencode({"connected": provider}), status_code=302)


@app.delete("/api/v1/payment/connections/{provider}")
async def disconnect_gateway(provider: str, user: UserProfile = Depends(require("ims:payments:manage"))):
    """Removes IMS's access: revoked at the provider (best effort), deleted here, checkout back to UPI."""
    p = _provider(provider)
    row = await db.fetch_one("SELECT tokens FROM gateway_connections WHERE org_id = ? AND provider = ?;", [user.org_id, provider])
    if not row:
        raise HTTPException(status_code=404, detail=f"{p.name} is not connected")
    revoked = True
    try:
        await p.revoke(unseal(row["tokens"], user.org_id, provider))
    except Exception as e:
        revoked = False
        gateway_log.warning("Could not revoke %s access of %s at the provider: %s", provider, user.org_id, getattr(e, "message", e))
    await db.execute("DELETE FROM gateway_connections WHERE org_id = ? AND provider = ?;", [user.org_id, provider])
    cfg = await _get_setting(user.org_id, "PAYMENT_HANDLE_CONFIG")
    if cfg and cfg.get("payment_gateway") == provider:
        await _save_setting(user.org_id, "PAYMENT_HANDLE_CONFIG", {**cfg, "payment_gateway": "upi_qr"}, "Payment handle and gateway settings")
    return {"success": True, "revoked_at_provider": revoked}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=4050, reload=True)


