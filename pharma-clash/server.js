const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const QUESTION_TIME = 15;
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const MATCH_LENGTHS = [10, 20, 30];
const RESULTS_MS = 4200;
const RECONNECT_MS = 15000;

const bankPath = path.join(__dirname, 'data', 'pharma_mcq_bank_500.json');
const bank = JSON.parse(fs.readFileSync(bankPath, 'utf8'));
if (!Array.isArray(bank.questions) || bank.questions.length !== 500) {
  throw new Error('Expected a 500-question pharma MCQ bank.');
}

const app = express();
const server = http.createServer(app);
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const wss = new WebSocketServer({ server });
const rooms = new Map();

const DIFFICULTY_PLAN = {
  10: ['easy','easy','easy','moderate','moderate','moderate','moderate','hard','hard','hard'],
  20: ['easy','easy','easy','easy','easy','moderate','moderate','moderate','moderate','moderate','moderate','moderate','moderate','hard','hard','hard','hard','hard','hard','hard'],
  30: ['easy','easy','easy','easy','easy','easy','easy','moderate','moderate','moderate','moderate','moderate','moderate','moderate','moderate','moderate','moderate','moderate','hard','hard','hard','hard','hard','hard','hard','hard','hard','hard','hard','hard']
};

const POWERUPS = ['double', 'antidote', 'adrenaline'];
const powerLabel = { double: 'Double Dose', antidote: 'Antidote', adrenaline: 'Adrenaline' };

function cleanName(name) {
  const s = String(name || 'Player').replace(/[<>]/g, '').trim().slice(0, 18);
  return s || 'Player';
}
function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg) { room.players.forEach(p => send(p.ws, msg)); }
function makeCode() {
  let code;
  do code = String(Math.floor(100000 + Math.random() * 900000)); while (rooms.has(code));
  return code;
}
function token() { return crypto.randomBytes(18).toString('hex'); }
function shuffle(a) {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
}
function canonicalQuestion(q) {
  return q.question.toLowerCase().replace(/\[[^\]]+\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function makeQuestionDeck(total) {
  const plan = DIFFICULTY_PLAN[total];
  const usedIds = new Set();
  const usedCanon = new Set();
  const deck = [];
  for (const difficulty of plan) {
    let pool = shuffle(bank.questions.filter(q => q.difficulty === difficulty && !usedIds.has(q.id) && !usedCanon.has(canonicalQuestion(q))));
    if (!pool.length) pool = shuffle(bank.questions.filter(q => q.difficulty === difficulty && !usedIds.has(q.id)));
    if (!pool.length) pool = shuffle(bank.questions.filter(q => !usedIds.has(q.id)));
    const q = pool[0];
    usedIds.add(q.id); usedCanon.add(canonicalQuestion(q));
    deck.push(prepareQuestion(q));
  }
  return deck;
}
function prepareQuestion(q) {
  const options = q.options.map((text, index) => ({ text, originalIndex: index }));
  const shuffled = shuffle(options);
  return {
    id: q.id,
    question: q.question,
    subject: q.subject,
    topic: q.topic,
    difficulty: q.difficulty,
    important: !!q.important,
    explanation: q.explanation,
    options: shuffled.map(x => x.text),
    correctIndex: shuffled.findIndex(x => x.originalIndex === q.answerIndex)
  };
}
function publicQuestion(q) {
  return { id:q.id, question:q.question, subject:q.subject, topic:q.topic, difficulty:q.difficulty, important:q.important, options:q.options };
}
function publicPlayer(p) {
  return {
    id:p.id, name:p.name, score:p.score, hp:p.hp, combo:p.combo,
    answered:p.answered, connected:!!p.ws, attackReady:p.attackReady,
    powerups:{ double:p.powerups.double, antidote:p.powerups.antidote, adrenaline:p.powerups.adrenaline }
  };
}
function snapshot(room) {
  const q = room.phase === 'question' && room.questions[room.round] ? publicQuestion(room.questions[room.round]) : null;
  return {
    type:'state', roomCode:room.code, hostId:room.hostId, phase:room.phase,
    players:room.players.map(publicPlayer), round:room.round, total:room.matchLength,
    timeLeft:room.timeLeft, question:q, votes:room.votes, voteByPlayer:room.voteByPlayer, matchLength:room.matchLength,
    tieOptions:room.tieOptions || []
  };
}
function newPlayer(id, name, ws, session) {
  return { id, session, name, ws, score:0, hp:100, combo:0, answered:false, attackReady:false,
    powerups:{double:0, antidote:0, adrenaline:0}, effects:{double:false, antidote:false, adrenaline:false}, pendingPowerups:[], lastAnswer:null };
}
function newRoom(code) {
  return { code, hostId:null, players:[], phase:'lobby', round:-1, matchLength:null,
    votes:{10:0,20:0,30:0}, voteByPlayer:{}, tieOptions:[], questions:[], timeLeft:0,
    timer:null, resultsTimer:null, currentAnswers:new Map() };
}
function resetPlayer(p) {
  p.score=0; p.hp=100; p.combo=0; p.answered=false; p.attackReady=false;
  p.powerups={double:0,antidote:0,adrenaline:0}; p.effects={double:false,antidote:false,adrenaline:false}; p.pendingPowerups=[]; p.lastAnswer=null;
}
function grantPowerup(room) {
  const connected = room.players.filter(p=>p.ws);
  if (!connected.length) return;
  connected.forEach(p => {
    const type = POWERUPS[Math.floor(Math.random()*POWERUPS.length)];
    p.powerups[type] += 1;
  });
  broadcast(room, {type:'powerupAward', players:room.players.map(publicPlayer)});
}
function startGame(room, selectedLength) {
  clearInterval(room.timer); clearTimeout(room.resultsTimer);
  room.matchLength = selectedLength || room.matchLength || 10;
  room.questions = makeQuestionDeck(room.matchLength);
  room.round = -1; room.phase='lobby'; room.timeLeft=0; room.tieOptions=[];
  room.players.forEach(resetPlayer);
  startRound(room);
}
function chooseLength(room) {
  const counts = MATCH_LENGTHS.map(n => [n, room.votes[n] || 0]);
  const max = Math.max(...counts.map(x=>x[1]));
  const leaders = counts.filter(x=>x[1]===max).map(x=>x[0]);
  if (max === 0) return {status:'waiting'};
  if (leaders.length > 1) return {status:'tie', options:leaders};
  return {status:'winner', length:leaders[0]};
}
function startAfterVoting(room) {
  if (room.players.length < MIN_PLAYERS) return;
  if (room.players.some(p=>!room.voteByPlayer[p.id])) return;
  const result = chooseLength(room);
  if (result.status==='winner') return startGame(room, result.length);
  room.tieOptions=result.options;
  room.phase='voteTie';
  broadcast(room, snapshot(room));
}
function startRound(room) {
  clearInterval(room.timer); room.timer=null;
  room.round += 1;
  if (room.round >= room.matchLength) return endGame(room);
  room.phase='question'; room.timeLeft=QUESTION_TIME; room.currentAnswers=new Map();
  room.players.forEach(p=>{p.answered=false;p.lastAnswer=null;});
  broadcast(room, {...snapshot(room), type:'round'});
  room.timer=setInterval(()=>{
    if (room.phase !== 'question') return;
    room.timeLeft -= 1;
    broadcast(room, {type:'tick', timeLeft:room.timeLeft});
    if (room.timeLeft <= 0) finishRound(room);
  },1000);
}
function scoreFor(timeLeft, player, correct) {
  if (!correct) return 0;
  const elapsed = QUESTION_TIME - timeLeft;
  let points = Math.max(75, 150 - Math.floor(elapsed * 8));
  if (player.effects.adrenaline) { points += 30; player.effects.adrenaline = false; }
  if (player.effects.double) { points *= 2; player.effects.double = false; }
  return points;
}
function finishRound(room) {
  if (room.phase !== 'question') return;
  clearInterval(room.timer); room.timer=null; room.phase='results';
  const q=room.questions[room.round];
  const correctText=q.options[q.correctIndex];
  broadcast(room,{type:'results', correctIndex:q.correctIndex, correctText, explanation:q.explanation,
    subject:q.subject, topic:q.topic, difficulty:q.difficulty, players:room.players.map(publicPlayer), round:room.round,
    total:room.matchLength});
  if ([2,5,7].includes(room.round)) grantPowerup(room);
  room.resultsTimer=setTimeout(()=> room.round+1 >= room.matchLength ? endGame(room) : startRound(room), RESULTS_MS);
}
function endGame(room) {
  clearInterval(room.timer); clearTimeout(room.resultsTimer);
  room.timer=null; room.resultsTimer=null; room.phase='finished';
  const standings=[...room.players].sort((a,b)=>b.score-a.score);
  broadcast(room,{type:'finished',players:standings.map(publicPlayer),matchLength:room.matchLength});
}
function applyVote(room, player, length) {
  length=Number(length); if (!MATCH_LENGTHS.includes(length)) return false;
  const old=room.voteByPlayer[player.id];
  if (old) room.votes[old]=Math.max(0,(room.votes[old]||0)-1);
  room.voteByPlayer[player.id]=length; room.votes[length]=(room.votes[length]||0)+1;
  return true;
}
function removePlayer(room, p) {
  const old=room.voteByPlayer[p.id];
  if(old) room.votes[old]=Math.max(0,(room.votes[old]||0)-1);
  delete room.voteByPlayer[p.id];
  room.players=room.players.filter(x=>x!==p);
  if(room.hostId===p.id) room.hostId=room.players[0]?.id||null;
  if(!room.players.length){ clearInterval(room.timer); clearTimeout(room.resultsTimer); rooms.delete(room.code); return; }
  broadcast(room,snapshot(room));
}

wss.on('connection', ws=>{
  ws.clientId=crypto.randomBytes(8).toString('hex'); ws.room=null; ws.session=null;
  ws.on('message', raw=>{
    let m; try{m=JSON.parse(raw);}catch{return send(ws,{type:'error',message:'Invalid message.'});}
    if(m.type==='create'){
      const code=makeCode(), session=token(), room=newRoom(code);
      const p=newPlayer(ws.clientId,cleanName(m.name),ws,session);
      room.hostId=p.id; room.players.push(p); rooms.set(code,room); ws.room=code; ws.session=session; ws.playerId=p.id;
      return send(ws,{...snapshot(room),session,me:p.id});
    }
    if(m.type==='join'){
      const room=rooms.get(String(m.code||''));
      if(!room) return send(ws,{type:'error',message:'Room not found. Check the 6-digit code.'});
      if(room.phase!=='lobby' && room.phase!=='voteTie' && room.phase!=='finished') return send(ws,{type:'error',message:'That match is already in progress.'});
      if(room.players.length>=MAX_PLAYERS) return send(ws,{type:'error',message:'Room is full (8 players).'});
      const session=token(), p=newPlayer(ws.clientId,cleanName(m.name),ws,session);
      room.players.push(p); ws.room=room.code; ws.session=session; ws.playerId=p.id;
      return send(ws,{...snapshot(room),session,me:p.id});
    }
    if(m.type==='reconnect'){
      const room=rooms.get(String(m.code||'')); if(!room) return send(ws,{type:'error',message:'Room expired.'});
      const p=room.players.find(x=>x.session===String(m.session||''));
      if(!p) return send(ws,{type:'error',message:'Reconnect session not found.'});
      if(p.ws && p.ws!==ws) p.ws.close();
      p.ws=ws; ws.playerId=p.id; ws.room=room.code; ws.session=p.session;
      return send(ws,{...snapshot(room),session:p.session,me:p.id,reconnected:true});
    }
    const room=rooms.get(ws.room); if(!room) return;
    const player=room.players.find(p=>p.id===ws.playerId);
    if(!player) return;

    if(m.type==='vote' && room.phase==='lobby'){
      if(applyVote(room,player,m.length)) { broadcast(room,snapshot(room)); startAfterVoting(room); }
      return;
    }
    if(m.type==='tieVote' && room.phase==='voteTie' && player.id===room.hostId){
      const length=Number(m.length); if(room.tieOptions.includes(length)) startGame(room,length);
      return;
    }
    if(m.type==='start' && player.id===room.hostId && room.phase==='lobby' && room.players.length>=MIN_PLAYERS){
      if(room.players.some(p=>!room.voteByPlayer[p.id])) return send(ws,{type:'error',message:'Everyone must vote for 10, 20, or 30 questions first.'});
      startAfterVoting(room); return;
    }
    if(m.type==='answer' && room.phase==='question' && !player.answered){
      player.answered=true;
      const q=room.questions[room.round];
      const index=Number(m.index);
      const correct=index===q.correctIndex;
      const points=scoreFor(room.timeLeft,player,correct);
      if(correct){ player.score += points; player.combo += 1; if(player.combo>=3) player.attackReady=true; }
      else player.combo=0;
      player.lastAnswer={correct,points,index};
      send(ws,{type:'answerAck',correct,points,combo:player.combo,attackReady:player.attackReady,correctIndex:q.correctIndex,correctText:q.options[q.correctIndex]});
      if(room.players.every(p=>p.answered)) finishRound(room);
      return;
    }
    if(m.type==='usePowerup' && room.phase==='question' && !player.answered){
      const type=String(m.powerup||'');
      if(!POWERUPS.includes(type) || player.powerups[type] <= 0) return send(ws,{type:'error',message:'That power-up is not available.'});
      player.powerups[type] -= 1;
      player.effects[type] = true;
      send(ws,{type:'powerupUsed',powerup:type,players:room.players.map(publicPlayer)});
      return;
    }
    if(m.type==='attack' && room.phase==='results' && player.attackReady){
      const target=room.players.find(p=>p.id===String(m.target));
      if(!target || target.id===player.id) return send(ws,{type:'error',message:'Choose another player.'});
      if(target.effects.antidote){ target.effects.antidote=false; player.attackReady=false; player.combo=0; broadcast(room,{type:'attackEvent',blocked:true,attacker:player.name,target:target.name,players:room.players.map(publicPlayer)}); return; }
      player.attackReady=false; player.combo=0; target.hp=Math.max(0,target.hp-10);
      broadcast(room,{type:'attackEvent',blocked:false,attacker:player.name,target:target.name,players:room.players.map(publicPlayer)});
      return;
    }
    if(m.type==='again' && room.phase==='finished' && player.id===room.hostId){ startGame(room,room.matchLength); return; }
  });
  ws.on('close',()=>{
    const room=rooms.get(ws.room); if(!room) return;
    const p=room.players.find(x=>x.id===ws.playerId); if(!p) return;
    p.ws=null;
    setTimeout(()=>{
      const r=rooms.get(ws.room); if(!r) return;
      const still=r.players.find(x=>x.session===p.session);
      if(still && !still.ws) removePlayer(r,still);
    },RECONNECT_MS);
  });
});

server.listen(PORT,()=>console.log(`Pharma Clash running on http://localhost:${PORT}`));
