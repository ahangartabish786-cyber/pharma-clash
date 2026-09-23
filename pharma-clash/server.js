const express=require('express');
const http=require('http');
const path=require('path');
const crypto=require('crypto');
const {WebSocketServer}=require('ws');
const app=express();
const server=http.createServer(app);
app.use(express.static(path.join(__dirname,'public')));
app.get('*',(_,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
const wss=new WebSocketServer({server});
const rooms=new Map();
const questions=[
 {cat:'Pharmacology',q:'Which receptor is primarily responsible for bronchodilation by salbutamol?',a:['α1','β1','β2','M3'],c:2},
 {cat:'Pharmaceutics',q:'What is the main purpose of a disintegrant in a tablet?',a:['Improve color','Promote tablet breakup','Increase sweetness','Prevent oxidation'],c:1},
 {cat:'Pharmaceutical Analysis',q:'Which technique is commonly used for separation and quantitative analysis of drug compounds?',a:['HPLC','TGA','DSC','Karl Fischer'],c:0},
 {cat:'Pharmacokinetics',q:'The time required for plasma drug concentration to decrease by half is called:',a:['Clearance','Half-life','Bioavailability','Volume of distribution'],c:1},
 {cat:'Industrial Pharmacy',q:'Which test is primarily used to evaluate tablet resistance to abrasion?',a:['Friability','Dissolution','Disintegration','Hardness'],c:0},
 {cat:'Medicinal Chemistry',q:'Which functional group is characteristic of an amide?',a:['R–CO–NR₂','R–OH','R–CHO','R–CO–R'],c:0},
 {cat:'Microbiology',q:'Which structure is primarily responsible for bacterial peptidoglycan synthesis?',a:['Ribosome','Cell wall','Mitochondrion','Golgi apparatus'],c:1},
 {cat:'Pharmaceutical Jurisprudence',q:'Which Indian legislation primarily regulates the import, manufacture, distribution and sale of drugs and cosmetics?',a:['Drugs and Cosmetics Act, 1940','Companies Act, 2013','RTI Act, 2005','Factories Act, 1948'],c:0},
 {cat:'Biochemistry',q:'Which organelle is the major site of oxidative phosphorylation?',a:['Lysosome','Ribosome','Mitochondrion','Golgi apparatus'],c:2},
 {cat:'Ocular Pharmaceutics',q:'Which dosage form is specifically designed for application to the eye?',a:['Ophthalmic ointment','Enteric tablet','Suppository','Transdermal patch'],c:0},
 {cat:'Pharmacology',q:'Which drug class blocks histamine H1 receptors?',a:['Antihistamines','ACE inhibitors','Loop diuretics','Antacids'],c:0},
 {cat:'Pharmaceutics',q:'A material added to a formulation to reduce interfacial tension between immiscible liquids is a:',a:['Surfactant','Disintegrant','Glidant','Binder'],c:0},
 {cat:'Pharmaceutical Analysis',q:'Beer-Lambert law relates absorbance primarily to:',a:['Concentration','Particle size','Viscosity','Melting point'],c:0},
 {cat:'Pharmacokinetics',q:'Which parameter describes the fraction of an administered dose reaching systemic circulation unchanged?',a:['Bioavailability','Clearance','Half-life','Loading dose'],c:0},
 {cat:'Pharmaceutics',q:'A rheometer is commonly used to characterize:',a:['Rheological behavior','Microbial sterility only','Tablet weight only','Elemental composition'],c:0}
];
function id(){return crypto.randomBytes(5).toString('hex')}
function roomCode(){let c;do c=String(Math.floor(100000+Math.random()*900000));while(rooms.has(c));return c}
function send(ws,m){if(ws&&ws.readyState===1)ws.send(JSON.stringify(m))}
function broadcast(r,m){r.players.forEach(p=>send(p.ws,m))}
function pub(r){return r.players.map(p=>({id:p.id,name:p.name,score:p.score,hp:p.hp,combo:p.combo,answered:p.answered,powerups:p.powerups,questionVote:p.questionVote}))}
function voteSummary(r){
 const counts={10:0,20:0,30:0};
 r.players.forEach(p=>{if(p.questionVote)counts[p.questionVote]++});
 return counts;
}
function chosenQuestionCount(r){
 const votes=r.players.map(p=>p.questionVote).filter(Boolean);
 if(!votes.length)return null;
 const counts=voteSummary(r);
 const max=Math.max(counts[10],counts[20],counts[30]);
 const winners=[10,20,30].filter(n=>counts[n]===max);
 return winners.length===1?winners[0]:null;
}
function snap(r){return {type:'state',room:r.code,hostId:r.hostId,phase:r.phase,round:r.round,time:r.time,players:pub(r),question:r.phase==='question'?{cat:r.question.cat,q:r.question.q,a:r.question.a}:null,questionVotes:voteSummary(r),questionCount:chosenQuestionCount(r)}}
function resetPlayers(r){r.players.forEach(p=>{p.score=0;p.hp=100;p.combo=0;p.answered=false;p.powerups=[];p.activePowerup=null;p.shield=false;p.questionVote=null})}
function buildQuestionDeck(count){
  const pool=questions.map((q,i)=>({...q,id:i}));
  const deck=[];
  let lastId=-1;
  while(deck.length<count){
    const roundPool=pool.filter(q=>q.id!==lastId);
    for(let i=roundPool.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[roundPool[i],roundPool[j]]=[roundPool[j],roundPool[i]]}
    for(const q of roundPool){
      if(deck.length>=count)break;
      deck.push({...q});
      lastId=q.id;
    }
  }
  return deck;
}
function startRound(r){clearTimeout(r.timer);r.round++;if(r.round>=r.questionCount){finishMatch(r);return}r.phase='question';r.question=r.questionDeck[r.round];r.time=15;r.players.forEach(p=>p.answered=false);broadcast(r,snap(r));r.timer=setInterval(()=>{r.time--;broadcast(r,{type:'tick',time:r.time});if(r.time<=0)finishRound(r)},1000)}
function finishRound(r){if(r.phase!=='question')return;clearInterval(r.timer);r.timer=null;r.phase='results';broadcast(r,{type:'results',correct:r.question.c,players:pub(r),round:r.round});r.timer=setTimeout(()=>startRound(r),2800)}
function finishMatch(r){clearInterval(r.timer);r.timer=null;r.phase='finished';broadcast(r,{type:'finished',players:pub(r)})}
function addPowerupIfMilestone(p,round){const map={2:'double',5:'shield',7:'adrenaline'};if(map[round]&&!p.powerups.includes(map[round]))p.powerups.push(map[round])}
wss.on('connection',ws=>{
 ws.id=id();
 ws.on('message',raw=>{
  let m;try{m=JSON.parse(raw)}catch{return}
  if(m.type==='create'){
   const code=roomCode(),r={code,hostId:ws.id,players:[],phase:'lobby',round:-1,time:0,timer:null,question:null,questionDeck:[],questionVotes:{}};
   r.players.push({id:ws.id,name:String(m.name||'Player').trim().slice(0,20)||'Player',score:0,hp:100,combo:0,answered:false,powerups:[],activePowerup:null,shield:false,questionVote:null,ws});rooms.set(code,r);ws.room=code;send(ws,snap(r));return
  }
  if(m.type==='join'){
   const r=rooms.get(String(m.code||''));if(!r)return send(ws,{type:'error',message:'Room not found. Check the 6-digit code.'});
   if(r.phase!=='lobby')return send(ws,{type:'error',message:'That battle has already started.'});
   if(r.players.length>=8)return send(ws,{type:'error',message:'Room is full (8 players).'});
   const name=String(m.name||'Player').trim().slice(0,20)||'Player';
   r.players.push({id:ws.id,name,score:0,hp:100,combo:0,answered:false,powerups:[],activePowerup:null,shield:false,questionVote:null,ws});ws.room=r.code;broadcast(r,snap(r));return
  }
  const r=rooms.get(ws.room);if(!r)return;const p=r.players.find(x=>x.id===ws.id);if(!p)return;
  if(m.type==='questionVote'&&r.phase==='lobby'){
   const n=Number(m.count);
   if(![10,20,30].includes(n))return;
   p.questionVote=n;
   const allVoted=r.players.every(x=>x.questionVote);
   const chosen=chosenQuestionCount(r);
   broadcast(r,{...snap(r),type:'voteUpdate',allVoted,chosen});
   return;
  }
  if(m.type==='start'&&p.id===r.hostId&&r.players.length>=2&&r.phase==='lobby'){
   if(!r.players.every(x=>x.questionVote)){send(ws,{type:'error',message:'Everyone must vote for 10, 20, or 30 questions before the battle starts.'});return}
   const chosen=chosenQuestionCount(r);
   if(!chosen){send(ws,{type:'error',message:'The vote is tied. The host must choose one of the tied options.'});return}
   resetPlayers(r);r.questionCount=chosen;r.questionDeck=buildQuestionDeck(chosen);startRound(r);return
  }
  if(m.type==='resolveVote'&&p.id===r.hostId&&r.phase==='lobby'){
   const n=Number(m.count);
   if(![10,20,30].includes(n))return;
   const counts=voteSummary(r), max=Math.max(counts[10],counts[20],counts[30]);
   if(counts[n]!==max)return;
   r.players.forEach(x=>x.questionVote=n);
   resetPlayers(r);r.questionCount=n;r.questionDeck=buildQuestionDeck(n);startRound(r);return
  }
  if(m.type==='answer'&&r.phase==='question'&&!p.answered){
   p.answered=true;const ok=Number(m.index)===r.question.c;
   if(ok){const elapsed=15-r.time;let pts=Math.max(75,150-elapsed*5);if(p.activePowerup==='double'){pts*=2;p.activePowerup=null;p.powerups=p.powerups.filter(x=>x!=='double')}if(p.activePowerup==='adrenaline'){pts+=50;p.activePowerup=null;p.powerups=p.powerups.filter(x=>x!=='adrenaline')}p.score+=pts;p.combo++;addPowerupIfMilestone(p,r.round)}else p.combo=0;
   send(ws,{type:'answerAck',correct:ok,points:ok?Math.max(75,150-(15-r.time)*5):0,combo:p.combo,players:pub(r)});
   broadcast(r,{type:'playerUpdate',players:pub(r)});
   if(r.players.every(x=>x.answered))finishRound(r);return
  }
  if(m.type==='attack'&&r.phase==='results'){
   const target=r.players.find(x=>x.id===m.target);if(!target||target.id===p.id||p.combo<3)return;
   if(target.shield){target.shield=false;target.powerups=target.powerups.filter(x=>x!=='shield');p.combo=0;broadcast(r,{type:'attackBlocked',attacker:p.name,target:target.name,players:pub(r)});return;}
   target.hp=Math.max(0,target.hp-10);p.combo=0;broadcast(r,{type:'attackEvent',attacker:p.name,target:target.name,players:pub(r)});return
  }
  if(m.type==='powerup'&&r.phase==='question'){
   const power=String(m.power);if(!p.powerups.includes(power)||p.activePowerup)return;
   if(power==='shield'){p.powerups=p.powerups.filter(x=>x!=='shield');p.shield=true;p.activePowerup='shield';broadcast(r,{type:'powerupEvent',name:p.name,power,players:pub(r)});}
   if(power==='adrenaline'){p.powerups=p.powerups.filter(x=>x!=='adrenaline');p.activePowerup='adrenaline';broadcast(r,{type:'powerupEvent',name:p.name,power,players:pub(r)});}
   if(power==='double'){p.powerups=p.powerups.filter(x=>x!=='double');p.activePowerup='double';broadcast(r,{type:'powerupEvent',name:p.name,power,players:pub(r)});}
   return
  }
  if(m.type==='again'&&r.phase==='finished'&&p.id===r.hostId){resetPlayers(r);r.questionDeck=buildQuestionDeck(r.questionCount||10);startRound(r);return}
  if(m.type==='home'&&p.id===r.hostId){clearInterval(r.timer);clearTimeout(r.timer);r.phase='lobby';r.round=-1;r.time=0;r.question=null;r.questionDeck=[];r.questionCount=null;r.players.forEach(x=>x.questionVote=null);resetPlayers(r);broadcast(r,snap(r));}
 });
 ws.on('close',()=>{const r=rooms.get(ws.room);if(!r)return;const p=r.players.find(x=>x.id===ws.id);if(!p)return;p.ws=null;setTimeout(()=>{const rr=rooms.get(ws.room);if(!rr)return;const q=rr.players.find(x=>x.id===ws.id);if(q&&q.ws===null){rr.players=rr.players.filter(x=>x.id!==ws.id);if(rr.hostId===ws.id)rr.hostId=rr.players[0]?.id||null;broadcast(rr,snap(rr));}if(rr.players.length===0){clearInterval(rr.timer);clearTimeout(rr.timer);rooms.delete(rr.code)}},15000)})
});
server.listen(process.env.PORT||3000,()=>console.log(`Pharma Clash on http://localhost:${process.env.PORT||3000}`));
