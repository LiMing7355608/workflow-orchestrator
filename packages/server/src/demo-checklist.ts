/** A visibly labelled, self-contained course fixture. Never interpolate the user's goal as HTML. */
export const demoChecklist = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>课程演示 · 彩排清单</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6fb;color:#1d304d;font:16px/1.6 system-ui,sans-serif}
main{max-width:620px;margin:clamp(12px,6vh,60px) auto;padding:clamp(18px,4vw,40px);background:white;border-radius:22px}
small{color:#365da2;font-weight:650;letter-spacing:.1em}h1{font-size:26px;margin:.5em 0 .2em}
p{margin:0 0 20px;color:#51647d;font-size:14px}progress{width:100%;accent-color:#13776e;height:10px}
label{display:flex;align-items:center;gap:12px;border-bottom:1px solid #e8edf5;padding:15px 0;cursor:pointer}
input{width:19px;height:19px;accent-color:#13776e}input:checked+span{color:#13776e;text-decoration:line-through}
footer{margin-top:24px;display:flex;align-items:center;justify-content:space-between;gap:10px}
button{border:0;border-radius:10px;padding:10px 17px;background:#214781;color:white;cursor:pointer;font:inherit}
</style>
<main>
<small>回放模式 · 固定示例</small>
<h1>课程演示彩排</h1><p>这是验证运行与预览的交互样例，并非真实模型按需求生成的成品。刷新后重置。</p>
<progress max="4" value="0" aria-label="彩排完成度"></progress>
<label><input type="checkbox"><span>说明需求与使用场景</span></label>
<label><input type="checkbox"><span>确认会议结论与分工</span></label>
<label><input type="checkbox"><span>核对实现与审查记录</span></label>
<label><input type="checkbox"><span>操作交付应用</span></label>
<footer><output aria-live="polite">已完成 0 / 4</output><button type="button">重新彩排</button></footer>
</main>
<script>
const tasks = Array.from(document.querySelectorAll('input'));
function update() {
  const count = tasks.filter(task => task.checked).length;
  document.querySelector('progress').value = count;
  document.querySelector('output').value = count === tasks.length ? '彩排完成！' : '已完成 ' + count + ' / ' + tasks.length;
}
document.addEventListener('change', update);
document.querySelector('button').onclick = () => { tasks.forEach(task => task.checked = false); update(); };
</script></html>
`;
