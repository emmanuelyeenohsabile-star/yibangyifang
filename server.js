const path = require("path");
const http = require("http");
const express = require("express");
const compression = require("compression");
const { ExpressPeerServer } = require("peer");

const PORT = Number(process.env.PORT || 3000);
const PEER_PATH = process.env.PEER_PATH || "/peerjs";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(compression());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/vendor", express.static(path.join(__dirname, "node_modules", "peerjs", "dist"), {
  maxAge: "7d",
  immutable: true,
}));

app.use(express.static(__dirname, {
  extensions: ["html"],
  maxAge: "1h",
}));

const server = http.createServer(app);
const peerServer = ExpressPeerServer(server, {
  path: "/",
  proxied: true,
  allow_discovery: false,
});

app.use(PEER_PATH, peerServer);

server.listen(PORT, () => {
  console.log(`Game server listening on http://0.0.0.0:${PORT}`);
});
