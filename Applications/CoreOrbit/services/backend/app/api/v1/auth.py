import hmac
import os
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, EmailStr
from app.core.security import create_access_token
from app.services.mock_data import MOCK_MEMBERS

router = APIRouter(prefix="/auth", tags=["Authentication"])

class LoginRequest(BaseModel):
    email: EmailStr
    password: str
    portal: str = "ADMIN" # ADMIN or MEMBER

@router.post("/login")
def login(req: LoginRequest):
    if req.portal == "ADMIN":
        expected_admin_pw = os.getenv("IRONCLUB_ADMIN_PASSWORD", "")
        if (
            req.email.lower() == "admin@ironclub.zolexora.io"
            and expected_admin_pw
            and hmac.compare_digest(req.password, expected_admin_pw)
        ):
            token = create_access_token({
                "sub": "usr-admin-01",
                "email": req.email,
                "role": "SUPER_ADMIN",
                "name": "Marcus Kane (Head Coach)"
            })
            return {
                "access_token": token,
                "token_type": "bearer",
                "user": {
                    "id": "usr-admin-01",
                    "email": req.email,
                    "name": "Marcus Kane",
                    "role": "SUPER_ADMIN",
                    "branchId": "branch-blr-01"
                }
            }
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")
    
    member = next((m for m in MOCK_MEMBERS if m["email"].lower() == req.email.lower()), None)
    expected_member_pw = os.getenv("IRONCLUB_MEMBER_PASSWORD", "")
    if not member or not expected_member_pw or not hmac.compare_digest(req.password, expected_member_pw):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")

    token = create_access_token({
        "sub": member["id"],
        "email": member["email"],
        "role": "MEMBER",
        "name": f"{member['firstName']} {member['lastName']}"
    })
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": member["id"],
            "membershipNumber": member["membershipNumber"],
            "email": member["email"],
            "name": f"{member['firstName']} {member['lastName']}",
            "role": "MEMBER",
            "tier": member["tier"],
            "avatarUrl": member["avatarUrl"]
        }
    }
