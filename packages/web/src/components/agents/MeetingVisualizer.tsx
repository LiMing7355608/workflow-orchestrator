import { Activity, Users, CheckCircle2, ShieldCheck, Zap, Network } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { AgentInterval } from '../../types/operations';
import { useRef, useLayoutEffect, useState, useEffect } from 'react';

export function MeetingVisualizer({ 
  roles, 
  intervals, 
  hasHost,
  speaker,
  onSpeaker
}: { 
  roles: string[]; 
  intervals: AgentInterval[]; 
  hasHost: boolean;
  speaker: string | null;
  onSpeaker: (voice: any) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const displayRoles = roles ? roles.filter(r => r !== '主持人') : [];
  const hasSolution = intervals ? intervals.some(e => e.role === 'plan') : false;

  const leftRoles = displayRoles.filter((_, i) => i % 2 === 0);
  const rightRoles = displayRoles.filter((_, i) => i % 2 !== 0);

  const [currentActive, setCurrentActive] = useState<string | null>(null);
  // 记录上一次播放时，数据的总长度
  const prevLengthRef = useRef<number>(0);
  const isFirstRun = useRef(true);

  useEffect(() => {
    if (!intervals || intervals.length === 0) return;

    const validSpeakers = intervals.filter(e => e.lane && e.lane !== '主持人');
    const currentLength = validSpeakers.length;

    // 首次加载页面：什么都不点，只记录当前长度，绝对不亮
    if (isFirstRun.current) {
      prevLengthRef.current = currentLength;
      isFirstRun.current = false;
      return;
    }

    // 🚨 核心逻辑：只有当真实的数据条数【变多】时，才说明有人刚刚发了新言
    if (currentLength > prevLengthRef.current) {
            // 精准截取这一次新增加的人（绝对不可能包含上一轮最后一个人）
      const newRecords = validSpeakers.slice(prevLengthRef.current || 0);

      // 更新长度记录，防止底层重复渲染触发
      prevLengthRef.current = currentLength;

      if (newRecords.length > 0) {
        let currentIndex = 0;
        setCurrentActive(newRecords[0]?.lane || null);

        const timer = setInterval(() => {
          currentIndex++;
          if (currentIndex >= newRecords.length) {
            // 这一波人播完了，强制熄灭，停止定时器
            setCurrentActive(null);
            clearInterval(timer);
          } else {
            // 亮下一个
            setCurrentActive(newRecords[currentIndex]?.lane || null);
          }
        }, 1500); // 1.5秒换一个人

        return () => clearInterval(timer);
      }
    }
  }, [intervals]);

  // 手动点击卡片优先
  const manualSpeaker = speaker?.replace('role:', '') ?? null;
  const rawSpeaker = manualSpeaker || currentActive;

  useLayoutEffect(() => {
    if (!hasHost || !containerRef.current || !centerRef.current || !svgRef.current) return;

    const updateLines = () => {
      if (!containerRef.current || !centerRef.current || !svgRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const centerRect = centerRef.current.getBoundingClientRect();
      const centerX = centerRect.left + centerRect.width / 2 - containerRect.left;
      const centerY = centerRect.top + centerRect.height / 2 - containerRect.top;

      svgRef.current.innerHTML = '';
      const nodes = containerRef.current.querySelectorAll('.role-node');
      
      nodes.forEach((node) => {
        const rect = node.getBoundingClientRect();
        const isLeft = node.getAttribute('data-side') === 'left';
        const nodeName = node?.getAttribute('data-agent');
        const nodeX = isLeft ? rect.right - containerRect.left : rect.left - containerRect.left;
        const nodeY = rect.top + rect.height / 2 - containerRect.top;
        
        const isLineActive = nodeName === rawSpeaker;

        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', nodeX.toString());
        line.setAttribute('y1', nodeY.toString());
        line.setAttribute('x2', centerX.toString());
        line.setAttribute('y2', centerY.toString());
        line.setAttribute('stroke', 'var(--color-accent)');
        line.setAttribute('stroke-width', isLineActive ? '2' : '1.5');
        line.setAttribute('stroke-dasharray', isLineActive ? 'none' : '4 4'); 
        line.setAttribute('opacity', isLineActive ? '0.9' : '0.3');
        line.style.transition = 'all 0.3s ease-in-out';
        svgRef.current?.appendChild(line);
      });
    };

    updateLines();
    const observer = new ResizeObserver(updateLines);
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [hasHost, displayRoles, rawSpeaker]); 

  if (!roles || roles.length === 0) return null;

  return (
    <div className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-sm relative overflow-hidden">
      <div className="flex items-center justify-between mb-4 relative z-10">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Activity className="size-4 text-accent" />
          会议协同态势监控
        </h3>
        <div className="flex gap-4 text-[11px] text-muted font-medium">
          <span className="flex items-center gap-1"><Users className="size-3" /> {displayRoles.length} 角色参与</span>
          <span className="flex items-center gap-1"><Network className="size-3" /> {hasHost ? '中心化协作' : '自由圆桌讨论'}</span>
          {hasSolution ? (
            <span className="flex items-center gap-1 text-success"><CheckCircle2 className="size-3" /> 共识已收敛</span>
          ) : (
            <span className="flex items-center gap-1 text-accent animate-pulse"><Zap className="size-3" /> 意见交换中</span>
          )}
        </div>
      </div>

      <div ref={containerRef} className="relative flex items-center justify-center py-8 bg-subtle/10 rounded-lg border border-line/50 min-h-[280px]">
        
        {hasHost && (
          <svg ref={svgRef} className="absolute inset-0 w-full h-full pointer-events-none z-0" />
        )}

        {hasHost ? (
          <div className="w-full max-w-4xl flex items-center justify-between px-8 gap-12">
            <div className="flex flex-col gap-4 flex-1 items-end z-10">
              {leftRoles.map((agent, idx) => (
                <div key={`${agent}-left-${idx}`} className="role-node" data-side="left" data-agent={agent}>
                  <RoleCard 
                    agent={agent} 
                    isActive={rawSpeaker === agent} 
                    onClick={() => onSpeaker(`role:${agent}`)} 
                  />
                </div>
              ))}
            </div>

            <div ref={centerRef} className="relative flex flex-col items-center justify-center flex-shrink-0 z-20">
              <div className="flex flex-col items-center justify-center size-28 rounded-full bg-surface border-2 border-accent/30 shadow-[0_0_20px_rgba(59,130,246,0.15)] relative">
                {!hasSolution && <span className="absolute inset-0 rounded-full border border-accent/40 animate-ping opacity-20" />}
                <ShieldCheck className="size-6 text-accent mb-1" />
                <span className="text-xs font-bold text-accent">会议中枢</span>
                <span className="text-[10px] text-accent/70 mt-0.5">调度者</span>
              </div>
            </div>

            <div className="flex flex-col gap-4 flex-1 items-start z-10">
              {rightRoles.map((agent, idx) => (
                <div key={`${agent}-right-${idx}`} className="role-node" data-side="right" data-agent={agent}>
                  <RoleCard 
                    agent={agent} 
                    isActive={rawSpeaker === agent} 
                    onClick={() => onSpeaker(`role:${agent}`)} 
                  />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-6 relative z-10 max-w-2xl px-6">
            {displayRoles.map((agent, idx) => (
              <RoleCard 
                key={`${agent}-free-${idx}`} 
                agent={agent} 
                isActive={rawSpeaker === agent} 
                onClick={() => onSpeaker(`role:${agent}`)} 
              />
            ))}
          </div>
        )}
      </div>
      
      <p className="text-center text-[10px] text-muted mt-3">
        {rawSpeaker 
          ? `当前正在听取 [${rawSpeaker}] 的意见...` 
          : '各 Agent 已就绪，等待下一轮指令'}
      </p>
    </div>
  );
}

function RoleCard({ agent, isActive, onClick }: { 
  agent: string; 
  isActive: boolean; 
  onClick: () => void 
}) {
  return (
    <button 
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-col p-2.5 rounded-lg border bg-surface transition-all duration-300 min-w-[120px] text-left",
        isActive ? "ring-2 ring-accent border-accent shadow-md bg-accent-soft/10 scale-105 z-30" : "border-line hover:border-line-strong opacity-80"
      )}
    >
      <div className="flex items-center gap-1.5 mb-1 w-full justify-between">
        <span className="text-[11px] font-semibold text-ink truncate max-w-[100px]" title={agent}>{agent}</span>
        <div className={cn("size-2 rounded-full shrink-0", isActive ? "bg-accent animate-pulse" : "bg-muted-foreground/30")} />
      </div>
      <span className="text-[9px] text-muted">{isActive ? '🎤 发言中' : '💤 旁听中'}</span>
    </button>
  );
}