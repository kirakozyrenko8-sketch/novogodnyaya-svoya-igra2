const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));
app.use(express.json({limit:'2mb'}));
const rooms = new Map();
const uid = () => crypto.randomUUID();
const makeCode = () => Math.random().toString(36).slice(2,6).toUpperCase();
function cleanGame(g={}) {
  const rounds = Array.isArray(g.rounds) ? g.rounds : [];
  return { title:String(g.title || 'Зимний квиз').slice(0,100), rounds:rounds.map((r,ri)=>({
    id:String(r.id||uid()), title:String(r.title||`Раунд ${ri+1}`).slice(0,80),
    categories:(Array.isArray(r.categories)?r.categories:[]).map((c,ci)=>({
      id:String(c.id||uid()), title:String(c.title||`Категория ${ci+1}`).slice(0,80),
      questions:(Array.isArray(c.questions)?c.questions:[]).map((q,qi)=>({
        id:String(q.id||uid()), type:['question','modifier','secret'].includes(q.type)?q.type:'question',
        points:Math.max(0,Math.min(100000,Number(q.points)||((qi+1)*100))),
        text:String(q.text||''), answer:String(q.answer||'')
      }))
    }))
  }))};
}
function state(r) {
 const round=r.game.rounds[r.roundIndex];
 return {code:r.code,title:r.game.title,game:r.game,players:[...r.players.values()],roundIndex:r.roundIndex,
  used:round?(r.usedByRound[round.id]||[]):[],current:r.current,buzz:r.buzz,buzzed:r.buzzed,
  secretChooserId:r.secretChooserId,phase:r.phase,final:r.final,notice:r.notice||''};
}
function send(r){io.to(r.code).emit('state',state(r));}
function usedCurrent(r){const rd=r.game.rounds[r.roundIndex]; if(!rd||!r.current)return; const a=r.usedByRound[rd.id]||(r.usedByRound[rd.id]=[]); if(!a.includes(r.current.questionId))a.push(r.current.questionId);}
function backBoard(r){usedCurrent(r);r.current=null;r.buzz=null;r.buzzed=[];r.secretChooserId=null;r.phase='board';}
function getRoom(s){return rooms.get(s.data.room);}
io.on('connection',s=>{
 s.on('host:create',({game}={},cb)=>{let code=makeCode();while(rooms.has(code))code=makeCode();const r={code,hostId:s.id,game:cleanGame(game),players:new Map(),roundIndex:0,usedByRound:{},current:null,buzz:null,buzzed:[],secretChooserId:null,phase:'board',notice:'',final:{question:'Финальный вопрос',answer:'',stakes:{},resolved:false}};rooms.set(code,r);s.join(code);s.data.room=code;s.data.role='host';cb?.({ok:true,state:state(r)});});
 s.on('player:join',({code,name}={},cb)=>{const r=rooms.get(String(code||'').toUpperCase());if(!r)return cb?.({ok:false,error:'Комната не найдена. Проверьте код.'});if(r.players.size>=8)return cb?.({ok:false,error:'В комнате уже 8 участников.'});name=String(name||'').trim().slice(0,30);if(!name)return cb?.({ok:false,error:'Введите имя.'});const p={id:s.id,name,score:0,online:true};r.players.set(s.id,p);s.join(r.code);s.data.room=r.code;s.data.role='player';cb?.({ok:true,state:state(r)});send(r);});
 s.on('state:get',(_,cb)=>{const r=getRoom(s);if(r)cb?.(state(r));});
 s.on('host:game',({game}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id)return;r.game=cleanGame(game);r.roundIndex=0;r.usedByRound={};r.current=null;r.buzz=null;r.buzzed=[];r.phase='board';r.notice='Пакет вопросов обновлён';send(r);});
 s.on('host:round',({index}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id||!Number.isInteger(index)||index<0||index>=r.game.rounds.length)return;r.roundIndex=index;r.current=null;r.buzz=null;r.buzzed=[];r.phase='board';r.notice='';send(r);});
 s.on('host:question',({categoryId,questionId}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id||r.phase==='final')return;const rd=r.game.rounds[r.roundIndex],cat=rd?.categories.find(c=>c.id===categoryId),q=cat?.questions.find(x=>x.id===questionId),used=rd?(r.usedByRound[rd.id]||[]):[];if(!q||used.includes(q.id))return;r.current={categoryId,questionId,question:q,categoryTitle:cat.title};r.buzz=null;r.buzzed=[];r.secretChooserId=null;r.phase='question';r.notice='';send(r);});
 s.on('player:buzz',(_,cb)=>{const r=getRoom(s);if(!r||s.data.role!=='player'||r.phase!=='question'||!r.current||r.buzz||r.buzzed.includes(s.id))return cb?.({ok:false,error:'Сейчас нажать нельзя.'});const p=r.players.get(s.id);if(!p)return cb?.({ok:false});const q=r.current.question;if(q.type==='modifier'){const effects=[['flip','ПЛЮС НА МИНУС'],['plus','+1000 БАЛЛОВ'],['minus','−1000 БАЛЛОВ']];const [type,label]=effects[Math.floor(Math.random()*effects.length)];if(type==='flip')p.score=-p.score;if(type==='plus')p.score+=1000;if(type==='minus')p.score-=1000;r.notice=`${p.name}: ${label}!`;backBoard(r);cb?.({ok:true,modifier:label});send(r);return;}r.buzz={playerId:s.id,playerName:p.name};if(q.type==='secret'){r.secretChooserId=s.id;r.phase='secretAssign';}cb?.({ok:true});send(r);});
 s.on('host:secretAssign',({playerId}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id||r.phase!=='secretAssign')return;const p=r.players.get(playerId);if(!p||playerId===r.secretChooserId)return;r.buzz={playerId:p.id,playerName:p.name,secret:true};r.notice=`Секретный вопрос получает ${p.name}`;r.phase='question';send(r);});
 s.on('host:resolve',({correct}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id||r.phase!=='question'||!r.current||!r.buzz)return;const q=r.current.question,p=r.players.get(r.buzz.playerId);if(p)p.score+=correct?Number(q.points):-Number(q.points);if(correct||q.type==='secret'){r.notice=p?`${p.name}: ${correct?'верно':'неверно'} (${correct?'+':'−'}${q.points})`:'';backBoard(r);}else{const failed=r.buzz.playerId,name=r.buzz.playerName;if(!r.buzzed.includes(failed))r.buzzed.push(failed);r.buzz=null;r.notice=`${name} ответил неверно. Остальные могут попробовать!`;const eligible=[...r.players.values()].filter(x=>x.online&&!r.buzzed.includes(x.id));if(!eligible.length)backBoard(r);}send(r);});
 s.on('host:score',({playerId,delta}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id)return;const p=r.players.get(playerId),n=Number(delta);if(p&&Number.isFinite(n)){p.score+=Math.trunc(n);send(r);}});
 s.on('host:final',({question,answer}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id)return;r.phase='final';r.current=null;r.buzz=null;r.final={question:String(question||'Финальный вопрос'),answer:String(answer||''),stakes:{},resolved:false};send(r);});
 s.on('player:stake',({amount}={},cb)=>{const r=getRoom(s);if(!r||s.data.role!=='player'||r.phase!=='final'||r.final.resolved)return cb?.({ok:false,error:'Ставки закрыты.'});const p=r.players.get(s.id),n=Math.trunc(Number(amount));if(!p||!Number.isFinite(n)||n<0||n>Math.max(0,p.score))return cb?.({ok:false,error:'Ставка не может превышать ваш положительный счёт.'});r.final.stakes[s.id]=n;cb?.({ok:true});send(r);});
 s.on('host:finalResolve',({correct}={})=>{const r=getRoom(s);if(!r||r.hostId!==s.id||r.phase!=='final'||r.final.resolved)return;for(const p of r.players.values()){const n=Number(r.final.stakes[p.id]||0);p.score+=correct?n:-n;}r.final.resolved=true;r.notice='Финал завершён';send(r);});
 s.on('host:back',()=>{const r=getRoom(s);if(!r||r.hostId!==s.id)return;backBoard(r);send(r);});
 s.on('disconnect',()=>{const r=getRoom(s);if(!r)return;if(r.players.has(s.id)){r.players.get(s.id).online=false;if(r.buzz?.playerId===s.id){r.buzz=null;if(r.current&&r.phase==='question'){const eligible=[...r.players.values()].filter(p=>p.online&&!r.buzzed.includes(p.id));if(!eligible.length)backBoard(r);}}send(r);}else if(r.hostId===s.id){r.notice='Ведущий отключился';send(r);}});
});
const port=process.env.PORT||3000;server.listen(port,'0.0.0.0',()=>console.log(`Winter Quiz listening on ${port}`));
