import json
import logging
import uuid
from typing import Any, Dict, List
from fastapi import WebSocket, status

logger = logging.getLogger("zolexora.websocket")

# Events carrying org-wide live telemetry or financial/compliance details.
_PRIVILEGED_EVENTS = frozenset({
    "trip.location",
    "trip.exception",
    "eway_bill.expiring",
    "fastag.toll_synced",
})


class ConnectionManager:
    def __init__(self):
        # Maps organisation_id -> List of active WebSockets
        self.active_connections: Dict[uuid.UUID, List[WebSocket]] = {}
        # Maps id(socket) -> whether socket holds unrestricted dispatch/tracking telemetry access
        self._privileged_sockets: Dict[int, bool] = {}

    async def connect(self, websocket: WebSocket, org_id: uuid.UUID, *, privileged_ops: bool = True):
        """Registers an already-accepted, authenticated socket."""
        if org_id not in self.active_connections:
            self.active_connections[org_id] = []
        self.active_connections[org_id].append(websocket)
        self._privileged_sockets[id(websocket)] = privileged_ops
        logger.info(
            "WebSocket connected for org %s (privileged=%s, total=%s)",
            org_id,
            privileged_ops,
            len(self.active_connections[org_id]),
        )

    def disconnect(self, websocket: WebSocket, org_id: uuid.UUID):
        self._privileged_sockets.pop(id(websocket), None)
        if org_id in self.active_connections:
            if websocket in self.active_connections[org_id]:
                self.active_connections[org_id].remove(websocket)
            if not self.active_connections[org_id]:
                del self.active_connections[org_id]
        logger.info(f"WebSocket disconnected for org {org_id}")

    async def disconnect_org(self, org_id: uuid.UUID) -> None:
        """Forcibly disconnect all WebSockets for an organisation (e.g., on suspension)."""
        sockets = list(self.active_connections.get(org_id, ()))
        for sock in sockets:
            self.disconnect(sock, org_id)
            try:
                await sock.close(code=status.WS_1008_POLICY_VIOLATION)
            except Exception:
                pass

    async def broadcast_to_org(self, org_id: uuid.UUID, event_type: str, data: Dict[str, Any]):
        """Broadcasts an operational event strictly to authorized sockets in the target organisation."""
        if org_id not in self.active_connections:
            return

        payload = json.dumps({
            "event": event_type,
            "organisation_id": str(org_id),
            "data": data,
        })
        restricted_event = event_type in _PRIVILEGED_EVENTS

        dead_sockets = []
        for socket in list(self.active_connections[org_id]):
            if restricted_event and not self._privileged_sockets.get(id(socket), False):
                continue
            try:
                await socket.send_text(payload)
            except Exception as e:
                logger.warning(f"Error sending WebSocket event {event_type}: {e}")
                dead_sockets.append(socket)

        for ds in dead_sockets:
            self.disconnect(ds, org_id)


ws_manager = ConnectionManager()
