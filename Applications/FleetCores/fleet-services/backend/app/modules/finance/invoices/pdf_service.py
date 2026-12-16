import io
from decimal import Decimal
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from app.modules.finance.invoices.models import Invoice


def _ensure_page_space(c: canvas.Canvas, y: float, needed: float, width: float, height: float, cont_title: str) -> float:
    if y - needed >= 60:
        return y
    c.showPage()
    new_y = height - 50
    c.setFont("Helvetica-Bold", 11)
    c.drawString(50, new_y, cont_title)
    c.line(50, new_y - 6, width - 50, new_y - 6)
    return new_y - 24


def generate_invoice_pdf_bytes(invoice: Invoice, organisation, customer, adjustments=None) -> bytes:
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    org_name = getattr(organisation, "name", "Organisation")
    cust_name = getattr(customer, "name", "Customer")

    # Header
    c.setFont("Helvetica-Bold", 16)
    c.drawString(50, height - 50, f"{org_name}")
    c.setFont("Helvetica", 10)
    if getattr(organisation, "address", None):
        c.drawString(50, height - 65, str(organisation.address)[:80])

    # Invoice Title
    c.setFont("Helvetica-Bold", 20)
    c.drawRightString(width - 50, height - 50, "INVOICE")

    c.setFont("Helvetica", 10)
    c.drawRightString(width - 50, height - 70, f"Invoice Number: {invoice.invoice_number}")
    c.drawRightString(width - 50, height - 85, f"Status: {getattr(invoice.status, 'value', invoice.status)}")
    c.drawRightString(width - 50, height - 100, f"Date: {invoice.invoice_date.strftime('%Y-%m-%d')}")
    c.drawRightString(width - 50, height - 115, f"Due Date: {invoice.due_date.strftime('%Y-%m-%d')}")

    # Billed To
    c.setFont("Helvetica-Bold", 12)
    c.drawString(50, height - 125, "Bill To:")
    c.setFont("Helvetica", 10)
    c.drawString(50, height - 140, f"{cust_name}")
    cust_address = getattr(customer, "billing_address", None) or getattr(customer, "address", None)
    if cust_address:
        c.drawString(50, height - 155, str(cust_address)[:80])

    def _draw_line_header(curr_y: float) -> float:
        c.setFont("Helvetica-Bold", 10)
        c.drawString(50, curr_y, "Description")
        c.drawRightString(width - 150, curr_y, "Qty")
        c.drawRightString(width - 100, curr_y, "Rate")
        c.drawRightString(width - 50, curr_y, "Amount")
        c.line(50, curr_y - 5, width - 50, curr_y - 5)
        c.setFont("Helvetica", 10)
        return curr_y - 20

    y = _draw_line_header(height - 200)
    for line in invoice.lines:
        if y < 80:
            y = _ensure_page_space(c, y, 40, width, height, f"INVOICE {invoice.invoice_number} (continued)")
            y = _draw_line_header(y)
        c.drawString(50, y, str(line.description)[:45])
        c.drawRightString(width - 150, y, str(line.quantity))
        c.drawRightString(width - 100, y, f"{line.unit_rate:.2f}")
        c.drawRightString(width - 50, y, f"{line.amount:.2f}")
        y -= 18

    y = _ensure_page_space(c, y, 130, width, height, f"INVOICE {invoice.invoice_number} — Summary")
    c.line(50, y, width - 50, y)
    y -= 16

    # Totals, Discounts & Tax Breakdown
    c.setFont("Helvetica", 10)
    c.drawRightString(width - 130, y, "Subtotal:")
    c.drawRightString(width - 50, y, f"{invoice.subtotal:.2f}")
    y -= 15

    discount_amt = Decimal(str(getattr(invoice, "discount_amount", 0) or 0))
    if discount_amt > 0:
        c.drawRightString(width - 130, y, "Discount:")
        c.drawRightString(width - 50, y, f"-{discount_amt:.2f}")
        y -= 15
        c.drawRightString(width - 130, y, "Taxable Amount:")
        c.drawRightString(width - 50, y, f"{invoice.taxable_amount:.2f}")
        y -= 15

    for tax in invoice.tax_lines:
        y = _ensure_page_space(c, y, 25, width, height, f"INVOICE {invoice.invoice_number} — Taxes")
        c.drawRightString(width - 130, y, f"{tax.tax_name} ({tax.tax_rate}%):")
        c.drawRightString(width - 50, y, f"{tax.tax_amount:.2f}")
        y -= 15

    c.setFont("Helvetica-Bold", 12)
    c.drawRightString(width - 130, y - 4, "Grand Total:")
    c.drawRightString(width - 50, y - 4, f"{invoice.currency} {invoice.grand_total:.2f}")
    y -= 24

    finalized_adjs = [a for a in (adjustments or []) if getattr(getattr(a, "status", None), "value", getattr(a, "status", None)) == "FINALIZED"]
    if finalized_adjs:
        y = _ensure_page_space(c, y, 50, width, height, f"INVOICE {invoice.invoice_number} — Adjustments")
        c.setFont("Helvetica-Bold", 10)
        c.drawString(50, y, "Adjustments (Credit / Debit Notes):")
        y -= 15
        c.setFont("Helvetica", 9)
        for adj in finalized_adjs:
            y = _ensure_page_space(c, y, 20, width, height, f"INVOICE {invoice.invoice_number} — Adjustments")
            nt = getattr(getattr(adj, "note_type", None), "value", getattr(adj, "note_type", ""))
            sign = "-" if nt == "CREDIT" else "+"
            c.drawString(50, y, f"{adj.note_number} ({nt}) · {str(adj.reason or '')[:42]}")
            c.drawRightString(width - 50, y, f"{sign}{invoice.currency} {adj.grand_total:.2f}")
            y -= 14
        y -= 6

    y = _ensure_page_space(c, y, 40, width, height, f"INVOICE {invoice.invoice_number} — Balance")
    c.setFont("Helvetica", 10)
    amount_paid = Decimal(str(getattr(invoice, "amount_paid", 0) or 0))
    amount_due = Decimal(str(getattr(invoice, "amount_due", 0) or 0))
    c.drawRightString(width - 130, y, "Amount Paid:")
    c.drawRightString(width - 50, y, f"{invoice.currency} {amount_paid:.2f}")
    y -= 16
    c.setFont("Helvetica-Bold", 11)
    c.drawRightString(width - 130, y, "Balance Due:")
    c.drawRightString(width - 50, y, f"{invoice.currency} {amount_due:.2f}")

    c.save()
    buffer.seek(0)
    return buffer.getvalue()


def generate_vendor_payable_pdf_bytes(payable, organisation, vendor) -> bytes:
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    org_name = getattr(organisation, "name", "Organisation")

    c.setFont("Helvetica-Bold", 16)
    c.drawString(50, height - 50, f"{org_name}")

    c.setFont("Helvetica-Bold", 20)
    c.drawRightString(width - 50, height - 50, "SETTLEMENT STATEMENT")

    c.setFont("Helvetica", 10)
    c.drawRightString(width - 50, height - 70, f"Ref: {payable.reference_number}")
    c.drawRightString(width - 50, height - 85, f"Date: {payable.created_at.strftime('%Y-%m-%d')}")

    c.setFont("Helvetica-Bold", 12)
    c.drawString(50, height - 120, "Payee:")
    c.setFont("Helvetica", 10)
    c.drawString(50, height - 135, f"{vendor.name if vendor else 'Unknown'}")

    def _draw_payable_header(curr_y: float) -> float:
        c.setFont("Helvetica-Bold", 10)
        c.drawString(50, curr_y, "Description")
        c.drawRightString(width - 50, curr_y, "Amount")
        c.line(50, curr_y - 5, width - 50, curr_y - 5)
        c.setFont("Helvetica", 10)
        return curr_y - 20

    y = _draw_payable_header(height - 200)
    for line in getattr(payable, "lines", []):
        if y < 80:
            y = _ensure_page_space(c, y, 40, width, height, f"PAYABLE {payable.reference_number} (continued)")
            y = _draw_payable_header(y)
        c.drawString(50, y, str(line.description)[:55])
        amt = f"-{line.amount:.2f}" if line.is_deduction else f"{line.amount:.2f}"
        c.drawRightString(width - 50, y, amt)
        y -= 18

    y = _ensure_page_space(c, y, 75, width, height, f"PAYABLE {payable.reference_number} — Totals")
    c.line(50, y, width - 50, y)
    y -= 16

    c.setFont("Helvetica", 10)
    c.drawRightString(width - 150, y, "Subtotal:")
    c.drawRightString(width - 50, y, f"{payable.subtotal:.2f}")
    y -= 15
    c.drawRightString(width - 150, y, "Deductions:")
    c.drawRightString(width - 50, y, f"-{payable.deductions:.2f}")
    y -= 15

    c.setFont("Helvetica-Bold", 12)
    c.drawRightString(width - 150, y - 5, "Net Payable:")
    c.drawRightString(width - 50, y - 5, f"{payable.currency} {payable.grand_total:.2f}")

    c.save()
    buffer.seek(0)
    return buffer.getvalue()


def generate_settlement_statement_pdf_bytes(statement, organisation, payee_name: str, payables=None) -> bytes:
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    org_name = getattr(organisation, "name", "Organisation")

    c.setFont("Helvetica-Bold", 16)
    c.drawString(50, height - 50, f"{org_name}")

    c.setFont("Helvetica-Bold", 18)
    c.drawRightString(width - 50, height - 50, "CONSOLIDATED SETTLEMENT")

    c.setFont("Helvetica", 10)
    c.drawRightString(width - 50, height - 70, f"Statement #: {statement.statement_number}")
    c.drawRightString(width - 50, height - 85, f"Statement Date: {statement.statement_date.strftime('%Y-%m-%d')}")
    if getattr(statement, "period_start", None) and getattr(statement, "period_end", None):
        c.drawRightString(
            width - 50,
            height - 100,
            f"Period: {statement.period_start.strftime('%Y-%m-%d')} to {statement.period_end.strftime('%Y-%m-%d')}",
        )

    c.setFont("Helvetica-Bold", 12)
    c.drawString(50, height - 125, "Payee:")
    c.setFont("Helvetica", 10)
    c.drawString(50, height - 140, payee_name or "Unknown")

    y = height - 185
    if payables:
        c.setFont("Helvetica-Bold", 10)
        c.drawString(50, y, "Payable Reference")
        c.drawRightString(width - 210, y, "Status")
        c.drawRightString(width - 120, y, "Deductions")
        c.drawRightString(width - 50, y, "Net Total")
        c.line(50, y - 5, width - 50, y - 5)
        y -= 20
        c.setFont("Helvetica", 9.5)
        for p in payables:
            if y < 80:
                y = _ensure_page_space(c, y, 40, width, height, f"STATEMENT {statement.statement_number} (continued)")
            c.drawString(50, y, str(p.reference_number)[:32])
            c.drawRightString(width - 210, y, str(getattr(p.status, "value", p.status)))
            c.drawRightString(width - 120, y, f"-{p.deductions:.2f}")
            c.drawRightString(width - 50, y, f"{p.grand_total:.2f}")
            y -= 16

    y = _ensure_page_space(c, y, 90, width, height, f"STATEMENT {statement.statement_number} — Summary")
    c.line(50, y, width - 50, y)
    y -= 18
    c.setFont("Helvetica", 10)
    c.drawRightString(width - 150, y, "Gross Payable:")
    c.drawRightString(width - 50, y, f"{statement.gross_payable:.2f}")
    y -= 16
    c.drawRightString(width - 150, y, "Total Deductions:")
    c.drawRightString(width - 50, y, f"-{statement.total_deductions:.2f}")
    y -= 16
    c.drawRightString(width - 150, y, "Total Advances:")
    c.drawRightString(width - 50, y, f"-{statement.total_advances:.2f}")
    y -= 20
    c.setFont("Helvetica-Bold", 12)
    c.drawRightString(width - 150, y, "Net Settlement:")
    c.drawRightString(width - 50, y, f"{statement.currency} {statement.net_payable:.2f}")

    c.save()
    buffer.seek(0)
    return buffer.getvalue()
