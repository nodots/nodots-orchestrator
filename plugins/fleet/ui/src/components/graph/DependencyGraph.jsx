import { useTheme } from '@mui/material/styles';
import { edgePath } from './graph.js';

// The graph as SVG: a band per phase, a box per package, a path per edge. The
// fleet-of-fleets graph (U3.3) draws programs in it, a band per fleet.
// Styling is by SVG presentation attributes only: fleet-ui's
// Content-Security-Policy blocks inline style attributes.
//
// An edge is solid when its dependency is merged, dashed otherwise. The
// critical path is red. A hover lights the hovered package, everything upstream
// and everything downstream, and dims the rest. A click selects a package, and
// a second click on it clears the selection.

const flag = (set, id) => (set ? String(set.has(id)) : undefined);

function short(text, n) {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

export default function DependencyGraph({ graph, box, critical, lit, litEdges, selected, onHover, onSelect, label = 'Dependency graph' }) {
  const theme = useTheme();
  const red = theme.palette.error.main;
  const onCritical = new Set(critical);
  const criticalEdge = new Set(critical.slice(1).map((id, i) => `${critical[i]}\n${id}`));
  const dim = id => lit && !lit.has(id);

  return (
    <svg
      role="group"
      aria-label={label}
      width={box.width}
      height={box.height}
      viewBox={`0 0 ${box.width} ${box.height}`}
    >
      <defs>
        <marker id="dep-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <polygon points="0,0 10,5 0,10" fill={theme.palette.text.secondary} />
        </marker>
        <marker id="dep-arrow-critical" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <polygon points="0,0 10,5 0,10" fill={red} />
        </marker>
      </defs>

      {box.bands.map((b, i) => (
        <g key={b.label} data-band={b.label}>
          <rect x={0} y={b.y} width={box.width} height={b.h} fill={i % 2 ? theme.palette.background.paper : theme.palette.action.hover} stroke={theme.palette.divider} />
          <text x={8} y={b.y + 17} fontSize={12} fontWeight={600} fill={theme.palette.text.secondary}>{b.label}</text>
        </g>
      ))}

      {graph.edges.map(e => {
        const isCritical = criticalEdge.has(`${e.from}\n${e.to}`);
        const merged = graph.byId.get(e.from).merged;
        const edgeLit = litEdges ? litEdges.has(`${e.from}\n${e.to}`) : null;
        return (
          <path
            key={`${e.from}->${e.to}`}
            data-from={e.from}
            data-to={e.to}
            data-critical={String(isCritical)}
            data-lit={edgeLit === null ? undefined : String(edgeLit)}
            d={edgePath(box.nodes.get(e.from), box.nodes.get(e.to))}
            fill="none"
            stroke={isCritical ? red : theme.palette.text.secondary}
            strokeWidth={isCritical || edgeLit ? 2.5 : 1.5}
            strokeDasharray={merged ? undefined : '6 4'}
            opacity={edgeLit === false ? 0.15 : 1}
            markerEnd={`url(#${isCritical ? 'dep-arrow-critical' : 'dep-arrow'})`}
          />
        );
      })}

      {graph.packages.map(p => {
        const n = box.nodes.get(p.id);
        const isCritical = onCritical.has(p.id);
        const isSelected = selected === p.id;
        const select = () => onSelect(p.id);
        return (
          <g
            key={p.id}
            data-node={p.id}
            data-in-band={p.phase || 'No phase'}
            data-critical={String(isCritical)}
            data-launchable={String(Boolean(p.launchable))}
            data-lit={flag(lit, p.id)}
            role="button"
            tabIndex={0}
            aria-label={p.launchable ? `${p.id}, launchable` : p.id}
            aria-pressed={String(isSelected)}
            cursor="pointer"
            opacity={dim(p.id) ? 0.25 : 1}
            onMouseEnter={() => onHover(p.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(p.id)}
            onBlur={() => onHover(null)}
            onClick={select}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } }}
          >
            <title>{p.title}</title>
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={6}
              fill={p.merged ? theme.palette.action.selected : theme.palette.background.paper}
              stroke={isCritical ? red : p.launchable ? theme.palette.success.main : theme.palette.grey[500]}
              strokeWidth={isSelected ? 3.5 : isCritical || p.launchable ? 2.5 : 1}
            />
            <text x={n.x + 8} y={n.y + 18} fontSize={13} fontWeight={600} fill={isCritical ? red : theme.palette.text.primary}>
              {p.launchable ? `${p.id} · launchable` : p.id}
            </text>
            <text x={n.x + 8} y={n.y + 36} fontSize={11} fill={theme.palette.text.secondary}>
              {short(p.title.startsWith(`${p.id} `) ? p.title.slice(p.id.length + 1) : p.title, 22)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
