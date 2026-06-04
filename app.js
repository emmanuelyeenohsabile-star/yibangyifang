const GRID_SIZE = 11;
const CELL_COUNT = 10;
const TOTAL_POINTS = GRID_SIZE * GRID_SIZE;
const HUMAN_COLOR = "black";
const AI_COLOR = "white";
const ROOM_API_BASE = "/api/rooms";
const ROOM_JOIN_TIMEOUT_MS = 30000;

const dom = {
  menuPanel: document.getElementById("menuPanel"),
  roomEntryPanel: document.getElementById("roomEntryPanel"),
  gamePanel: document.getElementById("gamePanel"),
  board: document.getElementById("board"),
  modeBadge: document.getElementById("modeBadge"),
  phaseBadge: document.getElementById("phaseBadge"),
  turnBadge: document.getElementById("turnBadge"),
  phaseText: document.getElementById("phaseText"),
  statusText: document.getElementById("statusText"),
  boardPhaseBanner: document.getElementById("boardPhaseBanner"),
  blackSquares: document.getElementById("blackSquares"),
  blackBars: document.getElementById("blackBars"),
  blackWeight: document.getElementById("blackWeight"),
  blackPending: document.getElementById("blackPending"),
  whiteSquares: document.getElementById("whiteSquares"),
  whiteBars: document.getElementById("whiteBars"),
  whiteWeight: document.getElementById("whiteWeight"),
  whitePending: document.getElementById("whitePending"),
  roomEntryStatus: document.getElementById("roomEntryStatus"),
  undoBlackBtn: document.getElementById("undoBlackBtn"),
  undoWhiteBtn: document.getElementById("undoWhiteBtn"),
  createRoomBtn: document.getElementById("createRoomBtn"),
  createdRoomCode: document.getElementById("createdRoomCode"),
  joinRoomCodeInput: document.getElementById("joinRoomCodeInput"),
  joinRoomBtn: document.getElementById("joinRoomBtn"),
  roomLeaveBtn: document.getElementById("roomLeaveBtn"),
  roomStatus: document.getElementById("roomStatus"),
  backToMenuBtn: document.getElementById("backToMenuBtn"),
};

const game = {
  currentView: "menu",
  mode: null,
  phase: "idle",
  board: createEmptyBoard(),
  currentTurn: "black",
  moveStarter: "black",
  nextMoveStarter: "black",
  nextPieceId: 1,
  selectedPoint: null,
  currentLegalTargets: [],
  captureQueue: [],
  usedPieceIds: createEmptyUsedPieceIds(),
  movementMemory: createMovementMemory(),
  undoRemaining: { black: 2, white: 2 },
  history: [],
  lastActor: null,
  winner: null,
  statusText: "等待开始。",
  phaseText: "请选择模式开始。",
  aiThinking: false,
  room: createRoomState(),
};

function createEmptyBoard() {
  return Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(null));
}

function createEmptyScoredStructures() {
  return {
    black: { squares: [], bars: [] },
    white: { squares: [], bars: [] },
  };
}

function createEmptyUsedPieceIds() {
  return {
    black: [],
    white: [],
  };
}

function createMovementMemory() {
  return {
    black: { seenSquares: [], seenBars: [], activeSquares: [], activeBars: [] },
    white: { seenSquares: [], seenBars: [], activeSquares: [], activeBars: [] },
  };
}

function createRoomState() {
  return {
    role: null,
    localColor: null,
    roomCode: "",
    peer: null,
    conn: null,
    connected: false,
    createdCode: "",
    statusText: "未连接。",
    joinTimeoutId: null,
    retainTimerId: null,
    retainUntil: 0,
    lastLeaveNotice: "",
    eventSource: null,
    transportReady: false,
    clientId: getRoomClientId(),
  };
}

function logRoomDebug(event, details = {}) {
  console.info(`[room] ${event}`, details);
}

function getRoomClientId() {
  const storageKey = "yibangyifang-room-client-id";
  const fallbackId = `room-client-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    const existing = window.localStorage.getItem(storageKey);
    if (existing) return existing;
    const created = window.crypto && typeof window.crypto.randomUUID === "function"
      ? window.crypto.randomUUID()
      : fallbackId;
    window.localStorage.setItem(storageKey, created);
    return created;
  } catch (error) {
    console.warn("[room] failed to access localStorage for client id", error);
    return fallbackId;
  }
}

async function postRoomRequest(path, payload) {
  const response = await fetch(`${ROOM_API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `room-request-failed-${response.status}`);
    error.type = data.type || "room-request-failed";
    throw error;
  }
  return data;
}

function closeRoomTransport() {
  if (game.room.eventSource) {
    game.room.eventSource.close();
  }
  game.room.eventSource = null;
  game.room.transportReady = false;
  game.room.peer = null;
}

function handleRoomServerEvent(event) {
  if (!event || typeof event !== "object") return;

  if (event.type === "peer-joined") {
    clearRetainTimer();
    if (game.room.role === "host" && game.room.roomCode === event.roomCode) {
      logRoomDebug("host-peer-joined", { roomCode: event.roomCode });
      game.room.connected = true;
      game.room.localColor = "black";
      game.room.statusText = `房间 ${event.roomCode} 已连接，你执黑棋。`;
      game.statusText = "对手已加入，黑棋先手。";
      showGameView();
      broadcastRoomState();
      render();
    }
    return;
  }

  if (event.type === "room-message") {
    applyRoomIncomingMessage(event.message);
    return;
  }

  if (event.type === "peer-left") {
    handleRoomPeerLeft(event);
  }
}

function applyRoomIncomingMessage(message) {
  if (!message || typeof message !== "object") return;
  if (message.type === "state") {
    loadSnapshot(message.snapshot);
    game.mode = "room";
    render();
    return;
  }
  if (message.type === "action" && game.room.role === "host") {
    applyAction(message.payload, { broadcast: true });
    return;
  }
  if (message.type === "notice") {
    game.room.lastLeaveNotice = message.message;
    game.room.statusText = message.message;
    game.statusText = message.message;
    if (game.room.role === "guest") {
      dom.joinRoomCodeInput.value = game.room.roomCode || "";
      showRoomEntryView(message.message);
    }
    render();
  }
}

function handleRoomPeerLeft(event) {
  clearJoinTimeout();
  game.room.connected = false;
  if (game.room.role === "host") {
    const notice = game.room.lastLeaveNotice || `对方已离开房间，房间 ${game.room.roomCode} 将保留 3 分钟。`;
    game.room.statusText = notice;
    game.statusText = notice;
    startRoomRetainCountdown();
  } else {
    const notice = game.room.lastLeaveNotice || `房间 ${game.room.roomCode} 已断开，可在 3 分钟内重新加入继续对局。`;
    game.room.statusText = notice;
    game.statusText = notice;
    dom.joinRoomCodeInput.value = game.room.roomCode || "";
    showRoomEntryView(notice);
  }
  game.room.lastLeaveNotice = "";
  render();
}

async function ensureRoomTransport() {
  if (
    game.room.transportReady &&
    game.room.eventSource &&
    game.room.eventSource.readyState !== EventSource.CLOSED
  ) {
    return;
  }

  closeRoomTransport();
  game.room.clientId = game.room.clientId || getRoomClientId();

  await new Promise((resolve, reject) => {
    let settled = false;
    const source = new EventSource(
      `${ROOM_API_BASE}/events?clientId=${encodeURIComponent(game.room.clientId)}`
    );

    source.onopen = () => {
      game.room.eventSource = source;
      game.room.peer = source;
      game.room.transportReady = true;
      logRoomDebug("transport-open", { clientId: game.room.clientId });
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    source.onmessage = (messageEvent) => {
      try {
        handleRoomServerEvent(JSON.parse(messageEvent.data));
      } catch (error) {
        console.error("[room] failed to parse server event", error);
      }
    };

    source.onerror = () => {
      game.room.transportReady = false;
      if (!settled) {
        settled = true;
        const error = new Error("room-transport-error");
        error.type = "transport-error";
        reject(error);
      }
    };
  });
}

function abandonRoomOnServer() {
  if (!game.room.roomCode || !game.room.clientId) return;
  postRoomRequest("/disconnect", {
    roomCode: game.room.roomCode,
    clientId: game.room.clientId,
  }).catch((error) => {
    logRoomDebug("disconnect-failed", {
      roomCode: game.room.roomCode,
      type: error.type || "unknown",
    });
  });
}

function leaveRoomOnServer(noticeMessage) {
  if (!game.room.roomCode || !game.room.clientId) return Promise.resolve();
  return postRoomRequest("/leave", {
    roomCode: game.room.roomCode,
    clientId: game.room.clientId,
    noticeMessage,
  });
}

function createPiece(color, id) {
  return { color, id };
}

function getCellColor(cell) {
  return cell ? cell.color : null;
}

function getCellId(cell) {
  return cell ? cell.id : null;
}

function otherColor(color) {
  return color === "black" ? "white" : "black";
}

function visibleColor(color) {
  return color === "black" ? "黑棋" : "白棋";
}

function visibleModeName(mode) {
  if (mode === "ai") return "人机对战";
  if (mode === "local") return "双人模式";
  if (mode === "room") return "私人房间";
  return "未开始";
}

function visiblePhaseName(phase) {
  if (phase === "placement") return "铺满落子阶段";
  if (phase === "capture") return "吃棋阶段";
  if (phase === "movement") return "走棋阶段";
  if (phase === "gameover") return "对局结束";
  return "等待开始";
}

function currentTurnLabel() {
  if (game.phase === "gameover" || game.phase === "idle") return "暂无回合";
  return `当前回合：${visibleColor(game.currentTurn)}`;
}

function pointKey(row, col) {
  return `${row},${col}`;
}

function parsePointKey(key) {
  const [row, col] = key.split(",").map(Number);
  return { row, col };
}

function deepClonePlain(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function createSnapshot() {
  return {
    mode: game.mode,
    phase: game.phase,
    board: deepClonePlain(game.board),
    currentTurn: game.currentTurn,
    moveStarter: game.moveStarter,
    nextMoveStarter: game.nextMoveStarter,
    nextPieceId: game.nextPieceId,
    captureQueue: deepClonePlain(game.captureQueue),
    usedPieceIds: deepClonePlain(game.usedPieceIds),
    movementMemory: deepClonePlain(game.movementMemory),
    undoRemaining: deepClonePlain(game.undoRemaining),
    selectedPoint: deepClonePlain(game.selectedPoint),
    currentLegalTargets: [...game.currentLegalTargets],
    lastActor: game.lastActor,
    winner: game.winner,
    statusText: game.statusText,
    phaseText: game.phaseText,
  };
}

function loadSnapshot(snapshot) {
  game.mode = snapshot.mode;
  game.phase = snapshot.phase;
  game.board = deepClonePlain(snapshot.board);
  game.currentTurn = snapshot.currentTurn;
  game.moveStarter = snapshot.moveStarter;
  game.nextMoveStarter = snapshot.nextMoveStarter;
  game.nextPieceId = snapshot.nextPieceId;
  game.captureQueue = deepClonePlain(snapshot.captureQueue);
  game.usedPieceIds = deepClonePlain(snapshot.usedPieceIds);
  game.movementMemory = deepClonePlain(snapshot.movementMemory);
  game.undoRemaining = deepClonePlain(snapshot.undoRemaining);
  game.selectedPoint = snapshot.selectedPoint ? deepClonePlain(snapshot.selectedPoint) : null;
  game.currentLegalTargets = snapshot.currentLegalTargets ? [...snapshot.currentLegalTargets] : [];
  game.lastActor = snapshot.lastActor || null;
  game.winner = snapshot.winner;
  game.statusText = snapshot.statusText;
  game.phaseText = snapshot.phaseText;
  game.aiThinking = false;
}

function pushHistory(actor, kind) {
  game.history.push({
    actor,
    kind,
    snapshot: createSnapshot(),
  });
  game.lastActor = actor;
}

function resetGameState(mode) {
  game.mode = mode;
  game.phase = "placement";
  game.board = createEmptyBoard();
  game.currentTurn = "black";
  game.moveStarter = "black";
  game.nextMoveStarter = "black";
  game.nextPieceId = 1;
  game.selectedPoint = null;
  game.currentLegalTargets = [];
  game.captureQueue = [];
  game.usedPieceIds = createEmptyUsedPieceIds();
  game.movementMemory = createMovementMemory();
  game.undoRemaining = { black: 2, white: 2 };
  game.history = [];
  game.lastActor = null;
  game.winner = null;
  game.statusText = "黑棋先手，开始铺满棋盘。";
  game.phaseText = "铺满阶段：轮流落子，填满全部落子点。";
  game.aiThinking = false;
}

function updateBackButton() {
  if (game.currentView === "menu") {
    dom.backToMenuBtn.classList.add("hidden");
    return;
  }
  dom.backToMenuBtn.classList.remove("hidden");
  dom.backToMenuBtn.textContent = game.currentView === "game" && game.mode === "room"
    ? "返回房间大厅"
    : "返回模式选择";
}

function showMenuView() {
  game.currentView = "menu";
  dom.menuPanel.classList.remove("hidden");
  dom.roomEntryPanel.classList.add("hidden");
  dom.gamePanel.classList.add("hidden");
  updateBackButton();
}

function showRoomEntryView(message) {
  game.currentView = "room-entry";
  dom.menuPanel.classList.add("hidden");
  dom.roomEntryPanel.classList.remove("hidden");
  dom.gamePanel.classList.add("hidden");
  if (message) {
    dom.roomEntryStatus.textContent = message;
  }
  updateBackButton();
}

function showGameView() {
  game.currentView = "game";
  dom.menuPanel.classList.add("hidden");
  dom.roomEntryPanel.classList.add("hidden");
  dom.gamePanel.classList.remove("hidden");
  updateBackButton();
}

function startMode(mode) {
  if (mode === "room") {
    game.mode = "room";
    game.phase = "idle";
    game.statusText = "请选择创建房间或加入房间。";
    game.phaseText = "私人房间大厅：连接成功后才进入棋盘。";
    showRoomEntryView("请选择创建房间或加入房间。");
    render();
    return;
  }

  destroyRoomInfrastructure({ keepMode: true });
  resetGameState(mode);
  showGameView();
  render();
  maybeRunAiTurn();
}

function returnToMenu() {
  if (game.currentView === "game" && game.mode === "room") {
    leaveCurrentRoomSession();
    return;
  }

  destroyRoomInfrastructure({ keepMode: false });
  game.mode = null;
  game.phase = "idle";
  game.board = createEmptyBoard();
  game.statusText = "等待开始。";
  game.phaseText = "请选择模式开始。";
  game.selectedPoint = null;
  game.currentLegalTargets = [];
  showMenuView();
  render();
}

function createBoardMarkup() {
  dom.board.innerHTML = "";
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "point";
      btn.dataset.row = String(row);
      btn.dataset.col = String(col);
      btn.style.left = `${5 + (col / CELL_COUNT) * 90}%`;
      btn.style.top = `${5 + (row / CELL_COUNT) * 90}%`;
      btn.addEventListener("click", () => handlePointClick(row, col));
      dom.board.appendChild(btn);
    }
  }
}

function handlePointClick(row, col) {
  if (!game.mode || game.winner) return;
  if (game.mode === "room" && !canLocalOperateColor(game.currentTurn)) return;

  if (game.mode === "room" && game.room.role === "guest") {
    const action = deriveBoardAction(row, col);
    if (!action) return;
    if (action.kind === "select") {
      applyAction(action);
    }
    sendRoomMessage({ type: "action", payload: action });
    return;
  }

  const action = deriveBoardAction(row, col);
  if (!action) return;
  applyAction(action, { broadcast: true });
}

function deriveBoardAction(row, col) {
  if (game.phase === "placement") {
    if (game.board[row][col]) return null;
    if (!canLocalOperateColor(game.currentTurn)) return null;
    return { kind: "place", row, col };
  }

  if (game.phase === "capture") {
    const attack = game.captureQueue[0];
    if (!attack) return null;
    if (getCellColor(game.board[row][col]) !== otherColor(attack.attacker)) return null;
    if (attack.protected.includes(pointKey(row, col))) return null;
    if (!canLocalOperateColor(attack.attacker)) return null;
    return { kind: "capture", row, col };
  }

  if (game.phase === "movement") {
    if (!canLocalOperateColor(game.currentTurn)) return null;
    const clickedColor = getCellColor(game.board[row][col]);
    if (!game.selectedPoint) {
      if (clickedColor !== game.currentTurn) return null;
      return { kind: "select", row, col };
    }
    if (clickedColor === game.currentTurn) {
      return { kind: "select", row, col };
    }
    const targetKey = pointKey(row, col);
    if (!game.currentLegalTargets.includes(targetKey)) return null;
    return { kind: "move", from: game.selectedPoint, to: { row, col } };
  }

  return null;
}

function applyAction(action, options = {}) {
  if (!action || game.winner) return;

  if (action.kind === "select") {
    selectPoint(action.row, action.col);
    render();
    return;
  }

  if (action.kind === "place") {
    performPlacement(action.row, action.col);
  } else if (action.kind === "capture") {
    performCapture(action.row, action.col);
  } else if (action.kind === "move") {
    performMove(action.from, action.to);
  } else if (action.kind === "undo") {
    performUndo(action.color);
  }

  if (options.broadcast) {
    broadcastRoomState();
  }
  render();
  maybeRunAiTurn();
}

function performPlacement(row, col) {
  if (game.phase !== "placement" || game.board[row][col]) return;
  pushHistory(game.currentTurn, "place");
  game.board[row][col] = createPiece(game.currentTurn, game.nextPieceId);
  game.nextPieceId += 1;

  if (countOccupied(game.board) === TOTAL_POINTS) {
    finalizePlacementPhase();
    return;
  }

  game.currentTurn = otherColor(game.currentTurn);
  game.statusText = `${visibleColor(game.currentTurn)}行动：继续铺满棋盘。`;
}

function finalizePlacementPhase() {
  const structures = collectPlacementStructures(game.board);
  const blackScore = calculateWeight(structures.black);
  const whiteScore = calculateWeight(structures.white);
  markUsedPiecesFromStructures("black", structures.black);
  markUsedPiecesFromStructures("white", structures.white);
  seedMovementMemoryFromBoard();

  if (blackScore === 0 && whiteScore === 0) {
    const diceResult = rollInitialCaptureDice();
    game.statusText = `铺满完成，双方都无方和棒。触发骰子：黑棋 ${diceResult.black}，白棋 ${diceResult.white}，${visibleColor(diceResult.firstColor)}先吃。`;
    game.phaseText = "吃棋阶段：首次铺满双方无方棒，已自动改用骰子决定吃棋顺序与吃棋数。";
    enterCapturePhase({
      source: "placement",
      firstColor: diceResult.firstColor,
      quotas: { black: diceResult.black, white: diceResult.white },
      nextMoveStarter: diceResult.firstColor,
    });
    return;
  }

  const firstColor = blackScore >= whiteScore ? "black" : "white";
  game.statusText = `铺满完成。黑棋可吃 ${blackScore}，白棋可吃 ${whiteScore}。`;
  game.phaseText = "吃棋阶段：首次布满棋盘后，系统自动进入吃棋。";
  enterCapturePhase({
    source: "placement",
    firstColor,
    quotas: { black: blackScore, white: whiteScore },
    nextMoveStarter: firstColor,
  });
}

function rollDie() {
  return Math.floor(Math.random() * 6) + 1;
}

function rollInitialCaptureDice() {
  let black = rollDie();
  let white = rollDie();

  while (black === white) {
    black = rollDie();
    white = rollDie();
  }

  return {
    black,
    white,
    firstColor: black > white ? "black" : "white",
  };
}

function performCapture(row, col) {
  const attack = game.captureQueue[0];
  if (!attack) return;
  const defender = otherColor(attack.attacker);
  if (getCellColor(game.board[row][col]) !== defender) return;
  if (attack.protected.includes(pointKey(row, col))) return;

  pushHistory(attack.attacker, "capture");
  game.board[row][col] = null;
  attack.remaining -= 1;

  if (countPieces(game.board, defender) === 0) {
    game.winner = attack.attacker;
    game.phase = "gameover";
    game.statusText = `${visibleColor(attack.attacker)}吃光了对手的棋子，获胜。`;
    game.phaseText = "对局结束。";
    return;
  }

  advanceCaptureQueue();
}

function performMove(from, to) {
  if (game.phase !== "movement") return;
  if (getCellColor(game.board[from.row][from.col]) !== game.currentTurn) return;
  if (game.board[to.row][to.col]) return;
  if (!isAdjacent(from, to)) return;

  pushHistory(game.currentTurn, "move");
  const movingPiece = game.board[from.row][from.col];
  game.board[from.row][from.col] = null;
  game.board[to.row][to.col] = movingPiece;
  game.selectedPoint = null;
  game.currentLegalTargets = [];

  const newCounts = getTriggeredStructureCounts(game.currentTurn);
  if (newCounts.weight > 0) {
    game.phaseText = "吃棋阶段：有一方形成了新的方或棒，立即进入吃棋。";
    game.statusText = `${visibleColor(game.currentTurn)}形成新方/棒，可吃 ${newCounts.weight} 子。`;
    enterCapturePhase({
      source: "movement",
      firstColor: game.currentTurn,
      quotas: { black: 0, white: 0, [game.currentTurn]: newCounts.weight },
      nextMoveStarter: otherColor(game.currentTurn),
    });
    return;
  }

  game.currentTurn = otherColor(game.currentTurn);
  game.statusText = `${visibleColor(game.currentTurn)}行动：移动一步，争取形成新的方或棒。`;
  ensureTurnCanMove();
}

function selectPoint(row, col) {
  if (game.phase !== "movement") return;
  if (getCellColor(game.board[row][col]) !== game.currentTurn) return;
  game.selectedPoint = { row, col };
  game.currentLegalTargets = getLegalTargets(row, col);
}

function enterCapturePhase({ source, firstColor, quotas, nextMoveStarter }) {
  game.phase = "capture";
  game.nextMoveStarter = nextMoveStarter;
  game.selectedPoint = null;
  game.currentLegalTargets = [];
  game.captureQueue = buildCaptureQueue(firstColor, quotas, source);
  advanceCaptureQueue();
}

function buildCaptureQueue(firstColor, quotas, source) {
  const order = [firstColor, otherColor(firstColor)];
  return order
    .filter((color) => quotas[color] > 0)
    .map((color) => ({
      attacker: color,
      remaining: quotas[color],
      protected: [],
      protectionMode: source,
    }));
}

function offsetOpponentCapture(attacker, shortage) {
  if (shortage <= 0) return;
  const defender = otherColor(attacker);
  const nextEntry = game.captureQueue.find((entry) => entry.attacker === defender);
  if (!nextEntry) return;
  nextEntry.remaining = Math.max(0, nextEntry.remaining - shortage);
}

function advanceCaptureQueue() {
  while (game.captureQueue.length > 0) {
    const current = game.captureQueue[0];
    if (current.remaining <= 0) {
      game.captureQueue.shift();
      continue;
    }

    current.protected = buildProtectedPointList(otherColor(current.attacker), current.protectionMode);
    const capturable = listCapturablePieces(current.attacker, current.protected);
    if (capturable.length < current.remaining) {
      const shortage = current.remaining - capturable.length;
      current.remaining = capturable.length;
      offsetOpponentCapture(current.attacker, shortage);
    }

    if (current.remaining <= 0) {
      game.captureQueue.shift();
      continue;
    }

    game.currentTurn = current.attacker;
    game.phase = "capture";
    game.statusText = `${visibleColor(current.attacker)}吃棋中，还可吃 ${current.remaining} 子。`;
    game.phaseText = "吃棋阶段：绿色边框棋子受保护，不能被吃掉。";
    return;
  }

  beginMovementPhase(game.nextMoveStarter);
}

function beginMovementPhase(startColor) {
  game.phase = "movement";
  game.moveStarter = startColor;
  game.currentTurn = startColor;
  game.selectedPoint = null;
  game.currentLegalTargets = [];
  game.statusText = `${visibleColor(startColor)}先走棋，寻找新的方或棒。`;
  game.phaseText = "走棋阶段：每次只能沿横线或竖线走一步到空位。";
  if (tryEnterImmediateMovementCapture(startColor)) {
    return;
  }
  syncActiveMovementLocations();
  ensureTurnCanMove();
}

function tryEnterImmediateMovementCapture(preferredColor) {
  if (game.phase !== "movement" || game.winner) return false;

  const order = [preferredColor, otherColor(preferredColor)];
  for (const color of order) {
    const newCounts = getTriggeredStructureCounts(color);
    if (newCounts.weight <= 0) continue;

    game.currentTurn = color;
    game.phaseText = "吃棋阶段：检测到新的方或棒，立即进入吃棋。";
    game.statusText = `${visibleColor(color)}形成新方/棒，可吃 ${newCounts.weight} 子。`;
    enterCapturePhase({
      source: "movement",
      firstColor: color,
      quotas: { black: 0, white: 0, [color]: newCounts.weight },
      nextMoveStarter: otherColor(color),
    });
    return true;
  }

  return false;
}

function ensureTurnCanMove() {
  if (game.phase !== "movement" || game.winner) return;
  const currentHasMove = playerHasMove(game.currentTurn);
  const nextColor = otherColor(game.currentTurn);
  const nextHasMove = playerHasMove(nextColor);

  if (currentHasMove) return;

  if (!nextHasMove) {
    game.phase = "gameover";
    game.winner = null;
    game.statusText = "双方都无法移动，本局平局。";
    game.phaseText = "对局结束。";
    return;
  }

  const stuckColor = game.currentTurn;
  game.currentTurn = nextColor;
  game.statusText = `${visibleColor(stuckColor)}无路可走，${visibleColor(nextColor)}自动接手走棋。`;
}

function performUndo(color) {
  if (game.undoRemaining[color] <= 0) return;
  if (game.mode === "ai" && color === HUMAN_COLOR) {
    undoHumanVsAiRound();
    return;
  }

  const last = game.history[game.history.length - 1];
  if (!last || last.actor !== color) return;

  loadSnapshot(last.snapshot);
  game.history.pop();
  game.lastActor = game.history.length > 0 ? game.history[game.history.length - 1].actor : null;
  game.undoRemaining[color] -= 1;
  game.statusText = `${visibleColor(color)}使用了一次悔棋。`;
}

function undoHumanVsAiRound() {
  if (game.undoRemaining.black <= 0 || game.history.length === 0) return;
  let restoredSnapshot = null;
  let removed = 0;

  while (game.history.length > 0 && removed < 2) {
    const entry = game.history.pop();
    restoredSnapshot = entry.snapshot;
    removed += 1;
    if (entry.actor === HUMAN_COLOR) break;
  }

  if (!restoredSnapshot) return;

  loadSnapshot(restoredSnapshot);
  game.lastActor = game.history.length > 0 ? game.history[game.history.length - 1].actor : null;
  game.undoRemaining.black -= 1;
  game.statusText = "已回退最近一轮人机操作。";
}

function countOccupied(board) {
  return board.flat().filter(Boolean).length;
}

function countPieces(board, color) {
  return board.flat().filter((cell) => getCellColor(cell) === color).length;
}

function collectPlacementStructures(board) {
  return {
    black: collectPlacementColorStructures(board, "black"),
    white: collectPlacementColorStructures(board, "white"),
  };
}

function collectPlacementColorStructures(board, color) {
  const squares = [];
  const bars = [];

  for (let row = 0; row < CELL_COUNT; row += 1) {
    for (let col = 0; col < CELL_COUNT; col += 1) {
      const corners = [
        { row, col, cell: board[row][col] },
        { row: row + 1, col, cell: board[row + 1][col] },
        { row, col: col + 1, cell: board[row][col + 1] },
        { row: row + 1, col: col + 1, cell: board[row + 1][col + 1] },
      ];
      const matches = corners.filter(({ cell }) => getCellColor(cell) === color);
      if (matches.length === 4) {
        const ids = matches.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
        squares.push({
          key: `S:${ids.join("-")}`,
          ids,
          points: matches.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
        });
      }
    }
  }

  for (let row = 0; row < GRID_SIZE; row += 1) {
    const line = [];
    for (let col = 0; col < GRID_SIZE; col += 1) {
      line.push({ row, col, cell: board[row][col] });
    }
    if (line.every(({ cell }) => getCellColor(cell) === color)) {
      const ids = line.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
      bars.push({
        key: `PR:${row}:${ids.join("-")}`,
        ids,
        points: line.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
      });
    }
  }

  for (let col = 0; col < GRID_SIZE; col += 1) {
    const line = [];
    for (let row = 0; row < GRID_SIZE; row += 1) {
      line.push({ row, col, cell: board[row][col] });
    }
    if (line.every(({ cell }) => getCellColor(cell) === color)) {
      const ids = line.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
      bars.push({
        key: `PC:${col}:${ids.join("-")}`,
        ids,
        points: line.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
      });
    }
  }

  return { squares, bars };
}

function collectMovementStructures(board) {
  return {
    black: collectMovementColorStructures(board, "black"),
    white: collectMovementColorStructures(board, "white"),
  };
}

function collectMovementColorStructures(board, color) {
  const squares = [];
  const bars = [];

  for (let row = 0; row < CELL_COUNT; row += 1) {
    for (let col = 0; col < CELL_COUNT; col += 1) {
      const corners = [
        { row, col, cell: board[row][col] },
        { row: row + 1, col, cell: board[row + 1][col] },
        { row, col: col + 1, cell: board[row][col + 1] },
        { row: row + 1, col: col + 1, cell: board[row + 1][col + 1] },
      ];
      const matches = corners.filter(({ cell }) => getCellColor(cell) === color);
      if (matches.length === 4) {
        const ids = matches.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
        squares.push({
          key: `S:${ids.join("-")}`,
          locationKey: `SQ:${row},${col}`,
          ids,
          points: matches.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
        });
      }
    }
  }

  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col <= GRID_SIZE - 6; col += 1) {
      const segment = [];
      for (let offset = 0; offset < 6; offset += 1) {
        segment.push({ row, col: col + offset, cell: board[row][col + offset] });
      }
      if (segment.every(({ cell }) => getCellColor(cell) === color)) {
        const ids = segment.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
        bars.push({
          key: `MB:${ids.join("-")}`,
          locationKey: `HB:${row},${col}`,
          ids,
          points: segment.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
        });
      }
    }
  }

  for (let col = 0; col < GRID_SIZE; col += 1) {
    for (let row = 0; row <= GRID_SIZE - 6; row += 1) {
      const segment = [];
      for (let offset = 0; offset < 6; offset += 1) {
        segment.push({ row: row + offset, col, cell: board[row + offset][col] });
      }
      if (segment.every(({ cell }) => getCellColor(cell) === color)) {
        const ids = segment.map(({ cell }) => getCellId(cell)).sort((a, b) => a - b);
        bars.push({
          key: `MB:${ids.join("-")}`,
          locationKey: `VB:${row},${col}`,
          ids,
          points: segment.map(({ row: pointRow, col: pointCol }) => ({ row: pointRow, col: pointCol })),
        });
      }
    }
  }

  return { squares, bars };
}

function serializeStructureIds(structures) {
  return {
    squares: structures.squares.map((entry) => entry.key),
    bars: structures.bars.map((entry) => entry.key),
  };
}

function calculateWeight(structures) {
  return structures.squares.length + structures.bars.length * 2;
}

function addUsedPieceIds(color, ids) {
  const used = new Set(game.usedPieceIds[color]);
  ids.forEach((id) => used.add(id));
  game.usedPieceIds[color] = [...used];
}

function markUsedPiecesFromStructures(color, structures) {
  [...structures.squares, ...structures.bars].forEach((entry) => {
    addUsedPieceIds(color, entry.ids);
  });
}

function countFreshIds(ids, usedIds) {
  return ids.filter((id) => !usedIds.has(id)).length;
}

function getTriggeredStructureCounts(color) {
  const structures = collectMovementStructures(game.board)[color];
  const historicalUsedIds = new Set(game.usedPieceIds[color]);
  const usedIds = new Set(game.usedPieceIds[color]);
  const activeSquares = new Set(game.movementMemory[color].activeSquares);
  const activeBars = new Set(game.movementMemory[color].activeBars);
  const acceptedSquares = [];
  const acceptedBars = [];

  structures.squares.forEach((entry) => {
    const isNewlyFormed = !activeSquares.has(entry.locationKey);
    if (!isNewlyFormed) return;
    if (countFreshIds(entry.ids, historicalUsedIds) >= 3) {
      acceptedSquares.push(entry);
    }
  });

  structures.bars.forEach((entry) => {
    const isNewlyFormed = !activeBars.has(entry.locationKey);
    if (!isNewlyFormed) return;
    if (countFreshIds(entry.ids, historicalUsedIds) >= 5) {
      acceptedBars.push(entry);
    }
  });

  [...acceptedSquares, ...acceptedBars].forEach((entry) => {
    entry.ids.forEach((id) => usedIds.add(id));
  });

  game.usedPieceIds[color] = [...usedIds];
  game.movementMemory[color].activeSquares = structures.squares.map((entry) => entry.locationKey);
  game.movementMemory[color].activeBars = structures.bars.map((entry) => entry.locationKey);

  return {
    squares: acceptedSquares.length,
    bars: acceptedBars.length,
    weight: acceptedSquares.length + acceptedBars.length * 2,
  };
}

function buildProtectedPointList(color, protectionMode) {
  const structures = protectionMode === "placement"
    ? collectPlacementColorStructures(game.board, color)
    : collectMovementColorStructures(game.board, color);
  const protectedPoints = new Set();
  [...structures.squares, ...structures.bars].forEach((entry) => {
    entry.points.forEach(({ row, col }) => {
      protectedPoints.add(pointKey(row, col));
    });
  });
  return [...protectedPoints];
}

function seedMovementMemoryFromBoard() {
  const structures = collectMovementStructures(game.board);
  ["black", "white"].forEach((color) => {
    game.movementMemory[color].seenSquares = structures[color].squares.map((entry) => entry.locationKey);
    game.movementMemory[color].seenBars = structures[color].bars.map((entry) => entry.locationKey);
    game.movementMemory[color].activeSquares = structures[color].squares.map((entry) => entry.locationKey);
    game.movementMemory[color].activeBars = structures[color].bars.map((entry) => entry.locationKey);
  });
}

function syncActiveMovementLocations() {
  const structures = collectMovementStructures(game.board);
  ["black", "white"].forEach((color) => {
    game.movementMemory[color].activeSquares = structures[color].squares.map((entry) => entry.locationKey);
    game.movementMemory[color].activeBars = structures[color].bars.map((entry) => entry.locationKey);
  });
}

function listCapturablePieces(attacker, protectedList) {
  const defender = otherColor(attacker);
  const protectedSet = new Set(protectedList);
  const result = [];

  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      if (getCellColor(game.board[row][col]) === defender && !protectedSet.has(pointKey(row, col))) {
        result.push({ row, col });
      }
    }
  }

  return result;
}

function isAdjacent(from, to) {
  return Math.abs(from.row - to.row) + Math.abs(from.col - to.col) === 1;
}

function getLegalTargets(row, col) {
  return [
    { row: row - 1, col },
    { row: row + 1, col },
    { row, col: col - 1 },
    { row, col: col + 1 },
  ]
    .filter(({ row: nextRow, col: nextCol }) =>
      nextRow >= 0 &&
      nextRow < GRID_SIZE &&
      nextCol >= 0 &&
      nextCol < GRID_SIZE &&
      !game.board[nextRow][nextCol]
    )
    .map(({ row: nextRow, col: nextCol }) => pointKey(nextRow, nextCol));
}

function playerHasMove(color) {
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      if (getCellColor(game.board[row][col]) === color && getLegalTargets(row, col).length > 0) {
        return true;
      }
    }
  }
  return false;
}

function getPendingCaptureCounts() {
  const pending = { black: 0, white: 0 };
  if (game.phase !== "capture") return pending;
  game.captureQueue.forEach((entry) => {
    pending[entry.attacker] = entry.remaining;
  });
  return pending;
}

function getDisplayStats() {
  const usePlacementRules =
    game.phase === "placement" ||
    (game.phase === "capture" && game.captureQueue[0] && game.captureQueue[0].protectionMode === "placement");
  const structures = usePlacementRules
    ? collectPlacementStructures(game.board)
    : collectMovementStructures(game.board);
  const pending = getPendingCaptureCounts();
  return {
    black: {
      squares: structures.black.squares.length,
      bars: structures.black.bars.length,
      weight: calculateWeight(structures.black),
      pending: pending.black,
    },
    white: {
      squares: structures.white.squares.length,
      bars: structures.white.bars.length,
      weight: calculateWeight(structures.white),
      pending: pending.white,
    },
  };
}

function getProtectedPointsForRender() {
  if (game.phase !== "capture" || game.captureQueue.length === 0) return new Set();
  return new Set(game.captureQueue[0].protected);
}

function canLocalOperateColor(color) {
  if (game.mode === "local") return true;
  if (game.mode === "ai") return color === HUMAN_COLOR && !game.aiThinking;
  if (game.mode === "room") {
    return game.room.connected && game.room.localColor === color && !game.aiThinking;
  }
  return false;
}

function render() {
  const stats = getDisplayStats();
  const protectedPoints = getProtectedPointsForRender();
  const selectedKey = game.selectedPoint ? pointKey(game.selectedPoint.row, game.selectedPoint.col) : null;
  const legalTargets = new Set(game.currentLegalTargets);

  dom.modeBadge.textContent = visibleModeName(game.mode);
  dom.phaseBadge.textContent = `当前阶段：${visiblePhaseName(game.phase)}`;
  dom.turnBadge.textContent = currentTurnLabel();
  dom.phaseText.textContent = game.phaseText;
  dom.statusText.textContent = game.statusText;
  dom.boardPhaseBanner.textContent = `当前阶段：${visiblePhaseName(game.phase)} | ${currentTurnLabel()} | ${game.statusText}`;

  dom.blackSquares.textContent = String(stats.black.squares);
  dom.blackBars.textContent = String(stats.black.bars);
  dom.blackWeight.textContent = String(stats.black.weight);
  dom.blackPending.textContent = String(stats.black.pending);
  dom.whiteSquares.textContent = String(stats.white.squares);
  dom.whiteBars.textContent = String(stats.white.bars);
  dom.whiteWeight.textContent = String(stats.white.weight);
  dom.whitePending.textContent = String(stats.white.pending);

  dom.undoBlackBtn.textContent = `黑方悔棋（${game.undoRemaining.black}）`;
  dom.undoWhiteBtn.textContent = `白方悔棋（${game.undoRemaining.white}）`;
  dom.undoBlackBtn.disabled = !canUndo("black");
  dom.undoWhiteBtn.disabled = !canUndo("white");
  dom.roomEntryStatus.textContent = game.mode === "room"
    ? game.room.statusText
    : "请选择创建房间或加入房间。";
  dom.createdRoomCode.textContent = game.room.createdCode || "未创建";
  dom.roomStatus.textContent = game.mode === "room" ? game.room.statusText : "未连接。";
  dom.roomStatus.classList.toggle("hidden", game.mode !== "room");
  dom.roomLeaveBtn.classList.toggle("hidden", !(game.mode === "room" && game.currentView === "game"));
  dom.roomLeaveBtn.disabled = !game.room.peer;

  [...dom.board.children].forEach((btn) => {
    const row = Number(btn.dataset.row);
    const col = Number(btn.dataset.col);
    const piece = game.board[row][col];
    const key = pointKey(row, col);

    btn.className = "point";
    btn.innerHTML = "";
    if (piece) {
      const stone = document.createElement("span");
      stone.className = `piece ${piece.color}`;
      const label = document.createElement("span");
      label.className = "piece-label";
      label.textContent = String(piece.id);
      stone.appendChild(label);
      btn.appendChild(stone);
    }
    if (protectedPoints.has(key)) {
      btn.classList.add("protected");
    }
    if (selectedKey === key) {
      btn.classList.add("selected");
    }
    if (legalTargets.has(key)) {
      btn.classList.add("target");
    }
  });

}

function canUndo(color) {
  if (game.undoRemaining[color] <= 0) return false;
  if (game.mode === "room") {
    return game.room.localColor === color && game.room.connected && game.lastActor === color;
  }
  if (game.history.length === 0) return false;
  if (game.mode === "ai") return color === HUMAN_COLOR;
  const last = game.history[game.history.length - 1];
  if (!last || last.actor !== color) return false;
  return true;
}

function maybeRunAiTurn() {
  if (game.mode !== "ai" || game.winner || game.aiThinking) return;

  if (game.phase === "movement" && !playerHasMove(AI_COLOR)) {
    ensureTurnCanMove();
    render();
  }

  if (game.currentTurn !== AI_COLOR || !canAiActNow()) return;

  game.aiThinking = true;
  game.statusText = "机器人正在思考。";
  render();

  window.setTimeout(() => {
    const action = chooseAiAction();
    game.aiThinking = false;
    if (action) {
      applyAction(action);
    } else {
      game.statusText = "机器人没有可执行的操作。";
      render();
    }
  }, 320);
}

function canAiActNow() {
  if (game.phase === "placement") return true;
  if (game.phase === "capture") {
    return game.captureQueue.length > 0 && game.captureQueue[0].attacker === AI_COLOR;
  }
  if (game.phase === "movement") return true;
  return false;
}

function chooseAiAction() {
  if (game.phase === "placement") return chooseAiPlacement();
  if (game.phase === "capture") return chooseAiCapture();
  if (game.phase === "movement") return chooseAiMove();
  return null;
}

function chooseAiPlacement() {
  const candidates = [];
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      if (game.board[row][col]) continue;
      game.board[row][col] = createPiece(AI_COLOR, -1);
      const score = calculateWeight(collectPlacementColorStructures(game.board, AI_COLOR)) * 18 - distanceToCenter(row, col);
      game.board[row][col] = null;
      candidates.push({ row, col, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { kind: "place", row: best.row, col: best.col } : null;
}

function chooseAiCapture() {
  const attack = game.captureQueue[0];
  if (!attack) return null;
  const targets = listCapturablePieces(AI_COLOR, attack.protected);
  if (targets.length === 0) return null;
  targets.sort((a, b) => distanceToCenter(a.row, a.col) - distanceToCenter(b.row, b.col));
  return { kind: "capture", row: targets[0].row, col: targets[0].col };
}

function chooseAiMove() {
  const options = [];
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      const piece = game.board[row][col];
      if (getCellColor(piece) !== AI_COLOR) continue;
      const targets = getLegalTargets(row, col).map(parsePointKey);
      targets.forEach((target) => {
        game.board[row][col] = null;
        game.board[target.row][target.col] = piece;
        const structures = collectMovementColorStructures(game.board, AI_COLOR);
        const usedIds = new Set(game.usedPieceIds[AI_COLOR]);
        const gainedSquares = structures.squares.filter((entry) => countFreshIds(entry.ids, usedIds) >= 3).length;
        const gainedBars = structures.bars.filter((entry) => countFreshIds(entry.ids, usedIds) >= 5).length;
        const score = gainedSquares * 120 + gainedBars * 180 - distanceToCenter(target.row, target.col);
        game.board[target.row][target.col] = null;
        game.board[row][col] = piece;
        options.push({ from: { row, col }, to: target, score });
      });
    }
  }
  options.sort((a, b) => b.score - a.score);
  const best = options[0];
  return best ? { kind: "move", from: best.from, to: best.to } : null;
}

function distanceToCenter(row, col) {
  return Math.abs(row - CELL_COUNT / 2) + Math.abs(col - CELL_COUNT / 2);
}

function setupModeButtons() {
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => startMode(btn.dataset.mode));
  });
}

function setupUndoButtons() {
  dom.undoBlackBtn.addEventListener("click", () => {
    const action = { kind: "undo", color: "black" };
    if (game.mode === "room" && game.room.role === "guest") {
      sendRoomMessage({ type: "action", payload: action });
      return;
    }
    applyAction(action, { broadcast: true });
  });

  dom.undoWhiteBtn.addEventListener("click", () => {
    const action = { kind: "undo", color: "white" };
    if (game.mode === "room" && game.room.role === "guest") {
      sendRoomMessage({ type: "action", payload: action });
      return;
    }
    applyAction(action, { broadcast: true });
  });
}

function setupRoomControls() {
  dom.createRoomBtn.addEventListener("click", createRoom);
  dom.joinRoomBtn.addEventListener("click", joinRoom);
  dom.roomLeaveBtn.addEventListener("click", leaveCurrentRoomSession);
}

function generateRoomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function clearJoinTimeout() {
  if (!game.room.joinTimeoutId) return;
  clearTimeout(game.room.joinTimeoutId);
  game.room.joinTimeoutId = null;
}

function clearRetainTimer() {
  if (!game.room.retainTimerId) return;
  clearTimeout(game.room.retainTimerId);
  game.room.retainTimerId = null;
}

function startRoomRetainCountdown() {
  clearRetainTimer();
  game.room.retainUntil = Date.now() + 180000;
  game.room.retainTimerId = window.setTimeout(() => {
    destroyRoomInfrastructure({ keepMode: true, preserveEntryMessage: true });
    game.statusText = "房间保留时间已到，已自动解散。";
    game.phaseText = "私人房间大厅：请重新创建或加入房间。";
    showRoomEntryView("房间保留时间已到，已自动解散。");
    render();
  }, 180000);
}

function destroyRoomInfrastructure(options = {}) {
  const { keepMode = false, preserveEntryMessage = false } = options;
  clearJoinTimeout();
  clearRetainTimer();
  abandonRoomOnServer();
  closeRoomTransport();
  const previousStatus = preserveEntryMessage ? game.room.statusText : "未连接。";
  game.room = createRoomState();
  if (preserveEntryMessage) {
    game.room.statusText = previousStatus;
  }
  if (!keepMode) {
    game.mode = null;
  }
}

function sendRoomNotice(message) {
  sendRoomMessage({ type: "notice", message });
}

function leaveCurrentRoomSession() {
  if (game.mode !== "room") return;

  const roomCode = game.room.roomCode;
  const leaveNotice = `对方已离开房间，房间 ${roomCode} 将保留 3 分钟，可重新输入房间号继续对局。`;
  if (game.room.connected) {
    leaveRoomOnServer(leaveNotice).catch((error) => {
      logRoomDebug("leave-room-failed", { roomCode, type: error.type || "unknown" });
    });
  }

  if (game.room.role === "host") {
    game.room.connected = false;
    game.room.statusText = `房间 ${roomCode} 已保留 3 分钟，可等待对方重连。`;
    game.statusText = `你已离开棋盘，房间 ${roomCode} 保留 3 分钟。`;
    game.phaseText = "私人房间大厅：重新进入房间可继续当前对局。";
    startRoomRetainCountdown();
    showRoomEntryView(game.room.statusText);
    render();
    return;
  }

  destroyRoomInfrastructure({ keepMode: true, preserveEntryMessage: true });
  game.mode = "room";
  game.statusText = `你已离开房间 ${roomCode}，可在 3 分钟内重新加入继续对局。`;
  game.phaseText = "私人房间大厅：重新输入房间号可继续。";
  dom.joinRoomCodeInput.value = roomCode || "";
  showRoomEntryView(`你已离开房间 ${roomCode}，可在 3 分钟内重新加入继续对局。`);
  render();
}

function createRoom() {
  destroyRoomInfrastructure({ keepMode: true });
  resetGameState("room");
  createHostRoomWithRetry(0);
  render();
}

async function createHostRoomWithRetry(attempt) {
  const roomCode = generateRoomCode();
  const hostId = `yibangyifang-${roomCode}`;
  logRoomDebug("host-create-start", { roomCode, attempt, hostId });
  game.room.createdCode = roomCode;
  game.room.roomCode = roomCode;
  game.room.statusText = `正在创建房间 ${roomCode}...`;
  game.statusText = `正在创建房间 ${roomCode}...`;
  render();

  try {
    await ensureRoomTransport();
    await postRoomRequest("/create", {
      roomCode,
      clientId: game.room.clientId,
    });
    logRoomDebug("host-create-open", { roomCode, hostId });
    game.room.role = "host";
    game.room.localColor = "black";
    game.room.connected = false;
    game.room.createdCode = roomCode;
    game.room.roomCode = roomCode;
    game.room.statusText = `已创建房间号 ${roomCode}，等待白棋加入。`;
    game.statusText = `你已成为房主，房间号 ${roomCode}，等待对手加入。`;
    dom.joinRoomCodeInput.value = roomCode;
    render();
  } catch (error) {
    logRoomDebug("host-create-error", { roomCode, hostId, type: error.type || "unknown" });
    if (error.type === "room-code-taken" && attempt < 5) {
      createHostRoomWithRetry(attempt + 1);
      return;
    }
    game.room.statusText = "创建房间失败，请稍后重试。";
    game.statusText = `创建房间失败：${error.type || "未知错误"}`;
    render();
  }
}

async function joinRoom() {
  const roomCode = dom.joinRoomCodeInput.value.trim();
  if (!roomCode) {
    game.statusText = "请输入房间号后再加入房间。";
    render();
    return;
  }

  destroyRoomInfrastructure({ keepMode: true });
  resetGameState("room");
  logRoomDebug("guest-join-start", { roomCode, timeoutMs: ROOM_JOIN_TIMEOUT_MS });
  game.room.role = "guest";
  game.room.localColor = "white";
  game.room.roomCode = roomCode;
  game.room.statusText = `正在尝试加入房间 ${roomCode}，最多等待 ${Math.round(ROOM_JOIN_TIMEOUT_MS / 1000)} 秒...`;
  game.statusText = `正在尝试加入房间 ${roomCode}，最多等待 ${Math.round(ROOM_JOIN_TIMEOUT_MS / 1000)} 秒...`;
  render();

  game.room.joinTimeoutId = window.setTimeout(() => {
    if (!game.room.connected) {
      logRoomDebug("guest-join-timeout", { roomCode, timeoutMs: ROOM_JOIN_TIMEOUT_MS });
      handleMissingRoom(roomCode, { type: "join-timeout" });
    }
  }, ROOM_JOIN_TIMEOUT_MS);

  try {
    await ensureRoomTransport();
    logRoomDebug("guest-peer-open", { roomCode });
    const response = await postRoomRequest("/join", {
      roomCode,
      clientId: game.room.clientId,
    });
    logRoomDebug("guest-connection-open", { roomCode });
    clearJoinTimeout();
    clearRetainTimer();
    game.room.connected = true;
    game.room.role = "guest";
    game.room.localColor = "white";
    game.room.roomCode = roomCode;
    game.room.statusText = `已加入房间 ${roomCode}，你执白棋。`;
    game.statusText = response.lastSnapshot
      ? `已加入房间 ${roomCode}，等待黑棋行动。`
      : `已加入房间 ${roomCode}，正在同步棋盘...`;
    showGameView();
    if (response.lastSnapshot) {
      loadSnapshot(response.lastSnapshot);
      game.mode = "room";
    }
    render();
  } catch (error) {
    logRoomDebug("guest-peer-error", { roomCode, type: error.type || "unknown" });
    clearJoinTimeout();
    handleMissingRoom(roomCode, error);
  }
}

function handleMissingRoom(roomCode, error) {
  const errorType = error && error.type ? error.type : "unknown";
  const isMissing = errorType === "peer-unavailable";
  const isTimeout = errorType === "join-timeout";
  logRoomDebug("guest-join-failed", { roomCode, type: errorType });
  game.room.connected = false;
  dom.joinRoomCodeInput.value = roomCode || "";
  game.room.statusText = isMissing
    ? `未找到房间 ${roomCode}。请确认房间号无误，或让房主重新创建后再试。`
    : isTimeout
      ? `连接房间 ${roomCode} 超时。跨地区网络可能较慢，请重试。`
      : "加入房间失败，请稍后重试。";
  game.statusText = isMissing
    ? `未找到房间 ${roomCode}。`
    : isTimeout
      ? `连接房间 ${roomCode} 超时，请重试。`
      : `加入房间失败：${errorType}`;
  showRoomEntryView(game.room.statusText);
  render();
}

function sendRoomMessage(message) {
  if (!game.room.roomCode || !game.room.clientId || !game.room.transportReady) return;
  postRoomRequest("/message", {
    roomCode: game.room.roomCode,
    clientId: game.room.clientId,
    message,
  }).catch((error) => {
    logRoomDebug("send-message-failed", {
      roomCode: game.room.roomCode,
      type: error.type || "unknown",
      messageType: message.type || "unknown",
    });
  });
}

function broadcastRoomState() {
  if (game.mode !== "room" || game.room.role !== "host" || !game.room.connected) return;
  sendRoomMessage({
    type: "state",
    snapshot: createSnapshot(),
  });
}

function init() {
  createBoardMarkup();
  setupModeButtons();
  setupUndoButtons();
  setupRoomControls();
  dom.backToMenuBtn.addEventListener("click", returnToMenu);
  showMenuView();
  render();
}

init();
