const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));
const rooms = new Map();

function code() { return Math.random().toString(36).slice(2, 6).toUpperCase(); }
function cleanGame(g) {
  const rounds = Array.isArray(g?.rounds) ? g.rounds : [];
  return {
    title: String(g?.title || "Новогодняя своя игра").slice(0,100),
    rounds: rounds.map((r, ri) => ({
      id: String(r.id || crypto.randomUUID()),
      title: String(r.title || `Раунд ${ri+1}`).slice(0,80),
      categories: (Array.isArray(r.categories) ? r.categories : []).map((c, ci) => ({
        id: String(c.id || crypto.randomUUID()),
        title: String(c.title || `Категория ${ci+1}`).slice(0,80),
        questions: (Array.isArray(c.questions) ? c.questions : []).map((q, qi) => ({
          id: String(q.id || crypto.randomUUID()),
          points: Math.max(0, Math.min(100000, Number(q.points) || (qi+1)*100)),
          text: String(q.text || ""),
          answer: String(q.answer || "")
        }))
      }))
    }))
  };
}
function publicState(room) {
  return {
    code: room.code, title: room.game.title, game: room.game,
    players: [...room.players.values()].map(p => ({id:p.id, name:p.name, score:p.score, online:p.online})),
    roundIndex: room.roundIndex, used: (room.usedByRound[room.game.rounds[room.roundIndex]?.id] || []), current: room.current,
    buzz: room.buzz, phase: room.phase, final: room.final,
    hostConnected: room.hostConnected
  };
}
function broadcast(room) { io.to(room.code).emit("state", publicState(room)); }
function roomFor(socket) { return [...rooms.values()].find(r => r.hostId === socket.id || r.players.has(socket.id) || socket.data.room === r.code); }

io.on("connection", socket => {
  socket.on("host:create", ({game} = {}, cb) => {
    let c = code(); while (rooms.has(c)) c = code();
    const room = {
      code:c, hostId:socket.id, hostConnected:true, game:cleanGame(game),
      players:new Map(), roundIndex:0, usedByRound:{}, current:null, buzz:null,
      phase:"board", final:{enabled:true, stakes:{}, question:"Финальный вопрос", answer:"", resolved:false}
    };
    rooms.set(c, room); socket.join(c); socket.data.room=c; socket.data.role="host";
    cb?.({ok:true, code:c, state:publicState(room)});
  });
  socket.on("player:join", ({code:c, name}={}, cb) => {
    const room = rooms.get(String(c||"").toUpperCase());
    if (!room) return cb?.({ok:false, error:"Комната не найдена. Проверьте код."});
    if (room.players.size >= 8) return cb?.({ok:false, error:"В комнате уже 8 участников."});
    const cleanName = String(name||"").trim().slice(0,30);
    if (!cleanName) return cb?.({ok:false,error:"Введите имя."});
    const id = socket.id;
    room.players.set(id,{id,name:cleanName,score:0,online:true});
    socket.join(room.code); socket.data.room=room.code; socket.data.role="player";
    cb?.({ok:true, state:publicState(room)});
    broadcast(room);
  });
  socket.on("state:get", (_, cb) => {
    const room=roomFor(socket); if(room) cb?.(publicState(room));
  });
  socket.on("host:game", ({game}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id) return;
    room.game=cleanGame(game); room.roundIndex=Math.min(room.roundIndex,Math.max(0,room.game.rounds.length-1));
    room.usedByRound={}; room.current=null; room.buzz=null; room.phase="board"; broadcast(room);
  });
  socket.on("host:round", ({index}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id) return;
    if(!Number.isInteger(index) || index<0 || index>=room.game.rounds.length) return;
    room.roundIndex=index; room.current=null; room.buzz=null; room.phase="board"; broadcast(room);
  });
  socket.on("host:question", ({categoryId, questionId}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id || room.phase==="final") return;
    const round=room.game.rounds[room.roundIndex];
    const cat=round?.categories.find(c=>c.id===categoryId);
    const q=cat?.questions.find(q=>q.id===questionId);
    const used = room.usedByRound[round.id] || [];
    if(!q || used.includes(q.id)) return;
    room.current={categoryId,questionId,question:q,categoryTitle:cat.title};
    room.buzz=null; room.phase="question"; broadcast(room);
  });
  socket.on("player:buzz", (_, cb) => {
    const room=roomFor(socket);
    if(!room || socket.data.role!=="player" || room.phase!=="question" || room.buzz) return cb?.({ok:false});
    room.buzz={playerId:socket.id, playerName:room.players.get(socket.id)?.name, at:Date.now()};
    cb?.({ok:true}); broadcast(room);
  });
  socket.on("host:resolve", ({correct}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id || room.phase!=="question" || !room.current) return;
    const q=room.current.question;
    if(room.buzz) {
      const p=room.players.get(room.buzz.playerId);
      if(p) p.score += correct ? Number(q.points) : -Number(q.points);
    }
    const round = room.game.rounds[room.roundIndex];
    const used = room.usedByRound[round.id] || (room.usedByRound[round.id] = []);
    used.push(q.id);
    room.current=null; room.buzz=null; room.phase="board";
    const allQuestions = round.categories.flatMap(c => c.questions);
    if(allQuestions.length > 0 && allQuestions.every(item => used.includes(item.id)) && room.roundIndex < room.game.rounds.length - 1) {
      room.roundIndex += 1;
    }
    broadcast(room);
  });
  socket.on("host:score", ({playerId, delta}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id) return;
    const p=room.players.get(playerId); const n=Number(delta);
    if(p && Number.isFinite(n)) { p.score += Math.trunc(n); broadcast(room); }
  });
  socket.on("host:final", ({question, answer}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id) return;
    room.phase="final"; room.current=null; room.buzz=null;
    room.final={enabled:true,question:String(question||"Финальный вопрос"),answer:String(answer||""),stakes:{},resolved:false};
    broadcast(room);
  });
  socket.on("player:stake", ({amount}={}, cb) => {
    const room=roomFor(socket); if(!room || socket.data.role!=="player" || room.phase!=="final" || room.final.resolved) return cb?.({ok:false,error:"Ставки сейчас закрыты."});
    const p=room.players.get(socket.id); const n=Math.trunc(Number(amount));
    if(!p || !Number.isFinite(n) || n<0 || n>Math.max(0,p.score)) return cb?.({ok:false,error:"Ставка должна быть от 0 до вашего текущего счёта."});
    room.final.stakes[socket.id]=n; cb?.({ok:true}); broadcast(room);
  });
  socket.on("host:finalResolve", ({results}={}) => {
    const room=roomFor(socket); if(!room || room.hostId!==socket.id || room.phase!=="final" || room.final.resolved) return;
    for(const p of room.players.values()) {
      const stake=Number(room.final.stakes[p.id]||0);
      if(results && results[p.id]===true) p.score += stake;
      else if(results && results[p.id]===false) p.score -= stake;
    }
    room.final.resolved=true; broadcast(room);
  });
  socket.on("disconnect", () => {
    const room=roomFor(socket);
    if(!room) return;
    if(room.hostId===socket.id) { room.hostConnected=false; broadcast(room); }
    const p=room.players.get(socket.id);
    if(p) { p.online=false; broadcast(room); }
  });
});
const port=process.env.PORT || 3000;
server.listen(port,()=>console.log(`Game server listening on ${port}`));
