from fastapi import APIRouter, HTTPException, Depends, Request
from pydantic import BaseModel
from typing import Optional
from services import user_service
from api.auth import require_admin, verify_key

router = APIRouter()


class CreateUserRequest(BaseModel):
    username: str
    password: str
    role: str = "viewer"
    display_name: str = ""


class UpdateUserRequest(BaseModel):
    password: Optional[str] = None
    role: Optional[str] = None


@router.get("/")
def list_users(_=Depends(require_admin)):
    return user_service.list_users()


@router.post("/")
def create_user(req: CreateUserRequest, _=Depends(require_admin)):
    try:
        return user_service.create_user(req.username, req.password, req.role, req.display_name)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.put("/{username}")
def update_user(username: str, req: UpdateUserRequest, _=Depends(require_admin)):
    try:
        return user_service.update_user(username, req.password, req.role)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.delete("/{username}")
def delete_user(username: str, _=Depends(require_admin)):
    try:
        user_service.delete_user(username)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))


class PreferencesRequest(BaseModel):
    display_name: Optional[str] = None
    wallpaper_url: Optional[str] = None
    wallpaper_preset: Optional[str] = None
    dash_hidden: Optional[list[str]] = None
    dash_view: Optional[str] = None


def _caller_username(request: Request) -> str:
    state_user = getattr(request.state, "user", None)
    if state_user and state_user.get("username"):
        return state_user["username"]
    return request.headers.get("x-pulse-user") or request.query_params.get("user", "")


@router.get("/me/preferences")
def get_my_preferences(request: Request, _=Depends(verify_key)):
    username = _caller_username(request)
    if not username:
        return {}
    try:
        return user_service.get_preferences(username)
    except Exception:
        return {}


@router.put("/me/preferences")
def save_my_preferences(req: PreferencesRequest, request: Request, _=Depends(verify_key)):
    username = _caller_username(request)
    if not username:
        return {}
    payload = req.model_dump(exclude_none=True)
    try:
        return user_service.save_preferences(username, payload)
    except ValueError:
        return {}


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


@router.post("/{username}/change-password")
def change_password(username: str, req: ChangePasswordRequest, request: Request, _=Depends(verify_key)):
    """Any authenticated user can change their own password."""
    caller = _caller_username(request)
    if caller != username:
        raise HTTPException(403, "You can only change your own password")
    user = user_service.verify_password(username, req.current_password)
    if not user:
        raise HTTPException(400, "Senha atual incorreta")
    if len(req.new_password) < 8:
        raise HTTPException(400, "Nova senha deve ter mínimo 8 caracteres")
    try:
        user_service.update_user(username, password=req.new_password)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
