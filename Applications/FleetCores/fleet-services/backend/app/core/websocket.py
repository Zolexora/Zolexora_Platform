import json
import logging
import uuid
from typing import Any, Dict, List
from fastapi import WebSocket, status

logger = logging.getLogger("zolexora.websocket")

class ConnectionManager:
    def __init__(self):
        # Maps organisation_id -> List of active WebSockets
        self.active_connections: Dict[uuid.UUID, List[WebSocket]] = {}
        # Maps id(socket) -> whether socket may receive organization-wide event details.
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

    def set_privileged(self, websocket: WebSocket, privileged_ops: bool) -> None:
        """Updates a connected socket after its permissions and scope are revalidated."""
        if id(websocket) in self._privileged_sockets:
            self._privileged_sockets[id(websocket)] = privileged_ops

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
        dead_sockets = []
        for socket in list(self.active_connections[org_id]):
            privileged = self._privileged_sockets.get(id(socket), False)
            # Scoped users need to know when to refresh, but event names and entity IDs
            # can reveal activity outside their assigned client/vendor/OU scope.
            message = payload if privileged else json.dumps({
                "event": "operations.changed",
                "organisation_id": str(org_id),
                "data": {},
            })
            try:
                await socket.send_text(message)
            except Exception as e:
                logger.warning(f"Error sending WebSocket event {event_type}: {e}")
                dead_sockets.append(socket)

        for ds in dead_sockets:
            self.disconnect(ds, org_id)


ws_manager = ConnectionManager()
