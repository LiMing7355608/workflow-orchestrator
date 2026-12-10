const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const html = fs.readFileSync(process.argv[2], 'utf8');
let script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
script = script.replace('      resetGame();\n      requestAnimationFrame(update);', '      globalThis.game = { state, keys, ball, paddle, targets, updateBall, updatePaddle };\n      resetGame();\n      requestAnimationFrame(update);');
function boot() {
  const elements = new Map();
  const listeners = {};
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  let frame;
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, {
      width: 900, height: 600, getContext: () => ctx, textContent: '',
      classList: new Set(), addEventListener(type, handler) { this[type] = handler; }
    });
    const el = elements.get(id);
    el.classList.remove = el.classList.delete.bind(el.classList);
    return el;
  };
  const context = {
    document: { getElementById, addEventListener(type, handler) { listeners[type] = handler; } },
    window: { addEventListener(type, handler) { listeners[type] = handler; } },
    requestAnimationFrame: (cb) => { frame = cb; }
  };
  vm.runInNewContext(script, context);
  return { ...context.game, el: getElementById, frame: (t) => frame(t),
    event: (type, code) => listeners[type]?.({ code, preventDefault() {} }) };
}
function check(name, fn) {
  try { fn(boot()); console.log('PASS', name); }
  catch (error) { console.log('FAIL', name, error.message.split('\n')[0]); process.exitCode = 1; }
}
check('initial HUD', g => { assert.equal(g.el('scoreValue').textContent, '0'); assert.equal(g.el('ballsValue').textContent, '3'); });
check('charge, release and prevent a second launch', g => {
  g.event('keydown', 'Space'); for (let t=16; t<700; t+=16) g.frame(t);
  assert.ok(g.state.power > 40); g.event('keyup', 'Space');
  assert.ok(g.state.ballInPlay && g.ball.vy < -500);
  const velocity = g.ball.vy; g.event('keydown', 'Space'); g.event('keyup', 'Space');
  assert.equal(g.ball.vy, velocity); assert.equal(g.state.powerCharging, false);
});
check('left and right move the paddle', g => {
  g.event('keydown', 'ArrowLeft'); g.updatePaddle(.02); assert.ok(g.paddle.x < 370);
  g.event('keyup', 'ArrowLeft'); g.event('keydown', 'ArrowRight'); g.updatePaddle(.04); assert.ok(g.paddle.x > 370);
});
check('three drains, final score and restart', g => {
  g.state.score = 120;
  for (let n=2; n>=0; n--) { g.state.ballInPlay = true; g.ball.y=620; g.updateBall(0); assert.equal(g.state.balls,n); }
  assert.equal(g.state.gameOver,true); assert.equal(g.el('finalScore').textContent,'120');
  g.el('restartButton').click(); assert.equal(g.state.score,0); assert.equal(g.state.balls,3);
  assert.equal(g.state.gameOver,false); assert.equal(g.ball.vy,0);
});
check('target contact once and separated re-hit scores again', g => {
  g.state.ballInPlay = true;
  const hit = () => { Object.assign(g.ball,{x:450,y:248,vx:0,vy:-360}); g.updateBall(0); };
  hit(); assert.equal(g.state.score,120); hit(); assert.equal(g.state.score,120);
  g.ball.y=530; g.updateBall(0); hit(); assert.equal(g.state.score,240);
});
check('low speed boundary reflection', g => {
  g.state.ballInPlay=true; Object.assign(g.ball,{x:51,y:100,vx:-360,vy:0});
  g.updateBall(.02); assert.ok(g.ball.vx>0 && g.ball.x>=48);
});
check('a missed keyup when losing focus must stop paddle movement', g => {
  g.event('keydown','ArrowLeft'); g.updatePaddle(.02);
  g.event('blur'); const x=g.paddle.x; g.updatePaddle(.02); assert.equal(g.paddle.x,x);
});
check('fast ball cannot cross the top wall over one allowed frame', g => {
  g.state.ballInPlay=true; Object.assign(g.ball,{x:450,y:49,vx:0,vy:-2200});
  g.updateBall(.033); assert.ok(g.ball.y>=48 && g.ball.vy>0);
});
check('reachable launch speed cannot leave side boundary from overlapping center', g => {
  g.state.ballInPlay=true; Object.assign(g.ball,{x:49,y:100,vx:-700,vy:0});
  g.updateBall(.033); assert.ok(g.ball.x>=48 && g.ball.vx>0);
});
