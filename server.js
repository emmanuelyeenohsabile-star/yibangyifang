const path = require("path");
const http = require("http");
const express = require("express");
const compression = require("compression");

const PORT = Number(process.env.PORT || 3000);
const ROOM_RETENTION_MS = 180000;

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(compression());
app.use(express.json());

const clientStreams = new Map();
const roomStore = new Map();

function sendRoomEvent(clientId, payload) {
  const stream = clientStreams.get(clientId);
  if (!stream) return false;
  stream.write(`data: ${JSON.stringify(payload)}\n\n`);
  return true;
}

function getRoom(roomCode) {
  const room = roomStore.get(roomCode);
  if (
    room &&
    room.expiresAt &&
    room.expiresAt <= Date.now() &&
    !room.guestClientId
  ) {
    roomStore.delete(roomCode);
    return null;
  }
  return room || null;
}

function deleteRoomIfEmpty(roomCode) {
  const room = roomStore.get(roomCode);
  if (!room) return;
  if (!room.hostClientId && !room.guestClientId) {
    roomStore.delete(roomCode);
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/rooms/events", (req, res) => {
  const clientId = String(req.query.clientId || "").trim();
  if (!clientId) {
    res.status(400).json({ error: "missing-client-id", type: "bad-request" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  res.write("data: {\"type\":\"transport-ready\"}\n\n");
  clientStreams.set(clientId, res);

  req.on("close", () => {
    if (clientStreams.get(clientId) === res) {
      clientStreams.delete(clientId);
    }
  });
});

app.post("/api/rooms/create", (req, res) => {
  const roomCode = String(req.body.roomCode || "").trim();
  const clientId = String(req.body.clientId || "").trim();

  if (!roomCode || !clientId) {
    res.status(400).json({ error: "missing-room-data", type: "bad-request" });
    return;
  }

  const existingRoom = getRoom(roomCode);
  if (existingRoom && existingRoom.hostClientId && existingRoom.hostClientId !== clientId) {
    res.status(409).json({ error: "room-code-taken", type: "room-code-taken" });
    return;
  }

  roomStore.set(roomCode, {
    roomCode,
    hostClientId: clientId,
    guestClientId: existingRoom ? existingRoom.guestClientId : null,
    lastSnapshot: existingRoom ? existingRoom.lastSnapshot : null,
    expiresAt: null,
  });

  res.json({ ok: true, roomCode, role: "host" });
});

app.post("/api/rooms/join", (req, res) => {
  const roomCode = String(req.body.roomCode || "").trim();
  const clientId = String(req.body.clientId || "").trim();
  const room = getRoom(roomCode);

  if (!room || !room.hostClientId) {
    res.status(404).json({ error: "peer-unavailable", type: "peer-unavailable" });
    return;
  }

  if (room.guestClientId && room.guestClientId !== clientId) {
    res.status(409).json({ error: "room-occupied", type: "room-occupied" });
    return;
  }

  room.guestClientId = clientId;
  room.expiresAt = null;
  sendRoomEvent(room.hostClientId, { type: "peer-joined", roomCode });
  res.json({
    ok: true,
    roomCode,
    role: "guest",
    lastSnapshot: room.lastSnapshot || null,
  });
});

app.post("/api/rooms/message", (req, res) => {
  const roomCode = String(req.body.roomCode || "").trim();
  const clientId = String(req.body.clientId || "").trim();
  const message = req.body.message;
  const room = getRoom(roomCode);

  if (!room || !message || typeof message !== "object") {
    res.status(404).json({ error: "room-not-found", type: "room-not-found" });
    return;
  }

  const isHost = room.hostClientId === clientId;
  const isGuest = room.guestClientId === clientId;
  if (!isHost && !isGuest) {
    res.status(403).json({ error: "not-room-member", type: "not-room-member" });
    return;
  }

  if (isHost && message.type === "state") {
    room.lastSnapshot = message.snapshot || null;
  }

  const targetClientId = isHost ? room.guestClientId : room.hostClientId;
  if (targetClientId) {
    sendRoomEvent(targetClientId, {
      type: "room-message",
      roomCode,
      message,
    });
  }

  res.json({ ok: true });
});

app.post("/api/rooms/leave", (req, res) => {
  const roomCode = String(req.body.roomCode || "").trim();
  const clientId = String(req.body.clientId || "").trim();
  const noticeMessage = typeof req.body.noticeMessage === "string" ? req.body.noticeMessage : "";
  const room = getRoom(roomCode);

  if (!room) {
    res.json({ ok: true });
    return;
  }

  const isHost = room.hostClientId === clientId;
  const targetClientId = isHost ? room.guestClientId : room.hostClientId;

  if (noticeMessage && targetClientId) {
    sendRoomEvent(targetClientId, {
      type: "room-message",
      roomCode,
      message: { type: "notice", message: noticeMessage },
    });
  }

  if (targetClientId) {
    sendRoomEvent(targetClientId, {
      type: "peer-left",
      roomCode,
      by: isHost ? "host" : "guest",
    });
  }

  if (isHost) {
    room.guestClientId = null;
  } else if (room.guestClientId === clientId) {
    room.guestClientId = null;
  }

  room.expiresAt = Date.now() + ROOM_RETENTION_MS;
  res.json({ ok: true });
});

app.post("/api/rooms/disconnect", (req, res) => {
  const roomCode = String(req.body.roomCode || "").trim();
  const clientId = String(req.body.clientId || "").trim();
  const room = getRoom(roomCode);

  if (!room) {
    res.json({ ok: true });
    return;
  }

  if (room.hostClientId === clientId) {
    if (room.guestClientId) {
      sendRoomEvent(room.guestClientId, {
        type: "peer-left",
        roomCode,
        by: "host",
      });
    }
    roomStore.delete(roomCode);
    res.json({ ok: true });
    return;
  }

  if (room.guestClientId === clientId) {
    if (room.hostClientId) {
      sendRoomEvent(room.hostClientId, {
        type: "peer-left",
        roomCode,
        by: "guest",
      });
    }
    room.guestClientId = null;
    room.expiresAt = Date.now() + ROOM_RETENTION_MS;
    deleteRoomIfEmpty(roomCode);
  }

  res.json({ ok: true });
});

app.use(express.static(__dirname, {
  extensions: ["html"],
  maxAge: "1h",
}));

const server = http.createServer(app);

server.listen(PORT, () => {
  console.log(`Game server listening on http://0.0.0.0:${PORT}`);
});
