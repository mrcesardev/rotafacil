/* Gráficos em SVG, sem dependências.
   Regras: marcas finas (colunas ≤ 24px, ponta arredondada de 4px, base reta), linha de 2px,
   espaço de 2px entre segmentos empilhados, grade discreta, tooltip ao passar o mouse,
   legenda quando há 2+ séries e tabela com os números (acessibilidade). */
const Charts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const nf = new Intl.NumberFormat('pt-BR');

  /** Escala "redonda": escolhe 3, 4 ou 5 divisões e o passo 1/2/2,5/5×10ⁿ que dá o menor máximo.
      Com integer, evita passos quebrados (2,5) para contagens. */
  function niceScale(v, integer = false) {
    if (!(v > 0)) return { max: 4, ticks: 4 };
    let best = null;
    for (const ticks of [4, 5, 3]) {
      const raw = v / ticks;
      const mag = 10 ** Math.floor(Math.log10(raw));
      const steps = (integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((m) => m * mag).filter((st) => !integer || st >= 1);
      const step = steps.find((st) => st >= raw) || Math.max(1, Math.ceil(raw));
      const max = step * ticks;
      if (!best || max < best.max) best = { max, ticks };
    }
    return best;
  }
  const r1 = (x) => Math.round(x * 10) / 10;

  /** Retângulo com a ponta de cima arredondada e a base reta. */
  function topRounded(x, y, w, h, r) {
    if (h <= 0) return '';
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  function rightRounded(x, y, w, h, r) {
    if (w <= 0) return '';
    r = Math.min(r, h / 2, w);
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  }

  function mount(el, draw) {
    el.classList.add('viz');
    let last = 0;
    const run = () => {
      const w = Math.round(el.clientWidth);
      if (!w || w === last) return;
      last = w;
      draw(w);
    };
    run();
    if (!el._ro) {
      el._ro = new ResizeObserver(() => run());
      el._ro.observe(el);
    }
    el._redraw = () => { last = 0; run(); };
  }

  function tipEl(el) {
    let t = el.querySelector('.viz-tip');
    if (!t) {
      t = document.createElement('div');
      t.className = 'viz-tip';
      t.hidden = true;
      el.appendChild(t);
    }
    return t;
  }
  function showTip(el, x, y, html) {
    const t = tipEl(el);
    t.innerHTML = html;
    t.hidden = false;
    const half = t.offsetWidth / 2;
    t.style.left = `${Math.max(half, Math.min(el.clientWidth - half, x))}px`;
    t.style.top = `${Math.max(t.offsetHeight + 10, y)}px`;
  }
  const hideTip = (el) => { const t = el.querySelector('.viz-tip'); if (t) t.hidden = true; };

  function legend(series, kind = 'box') {
    if (series.length < 2) return '';
    return `<div class="legend">${series.map((s) => `<span><i class="${kind}" style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
  }

  function table(head, rows) {
    return `<details class="table-view"><summary>Ver tabela</summary><div class="table-wrap"><table>
      <thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  }

  function axisY(svg, { left, right, top, h, max, fmt, w, ticks = 4 }) {
    let g = '';
    for (let i = 0; i <= ticks; i++) {
      const v = (max / ticks) * i;
      const y = top + h - (h * i) / ticks;
      g += `<line x1="${left}" x2="${w - right}" y1="${y}" y2="${y}" stroke="var(${i ? '--grid' : '--axis'})" stroke-width="1" shape-rendering="crispEdges"/>`;
      g += `<text x="${left - 6}" y="${y + 3.5}" text-anchor="end">${esc(fmt(v))}</text>`;
    }
    svg.insertAdjacentHTML('beforeend', g);
  }

  function xLabels(n, plotW) {
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 46))));
    // o último dia sempre aparece; some o rótulo regular que ficaria colado nele
    return (i) => i === n - 1 || (i % every === 0 && n - 1 - i >= Math.ceil(every * 0.75));
  }

  function newSvg(w, h, label) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
    return svg;
  }

  /**
   * Colunas (empilhadas quando há várias séries).
   * opts: { categories, catLabel(c), series:[{key,label,color}], rows:[{…}] (uma por categoria), yFmt, height, title, tipTitle(c) }
   */
  function columns(el, opts) {
    const { categories, series, rows } = opts;
    const catLabel = opts.catLabel || String;
    const yFmt = opts.yFmt || ((v) => nf.format(Math.round(v)));
    const H = opts.height || 220;
    const totals = rows.map((r) => series.reduce((a, s) => a + (r[s.key] || 0), 0));
    if (!totals.some((t) => t > 0)) {
      el.innerHTML = `<div class="viz-empty">${esc(opts.empty || 'Sem dados no período.')}</div>`;
      return;
    }
    mount(el, (W) => {
      el.innerHTML = legend(series);
      const m = { left: 36, right: 6, top: 10, bottom: 22 };
      const pw = W - m.left - m.right;
      const ph = H - m.top - m.bottom;
      const sc = niceScale(Math.max(...totals), opts.integer !== false && totals.every(Number.isInteger));
      const max = sc.max;
      const band = pw / categories.length;
      const bw = Math.max(3, Math.min(24, band * 0.62));
      const svg = newSvg(W, H, opts.title || 'Gráfico de colunas');
      axisY(svg, { left: m.left, right: m.right, top: m.top, h: ph, max, fmt: yFmt, w: W, ticks: sc.ticks });
      const showX = xLabels(categories.length, pw);
      let g = '';
      categories.forEach((c, i) => {
        const cx = m.left + band * i + band / 2;
        const x = cx - bw / 2;
        let y = m.top + ph;
        const segs = series.map((s) => ({ s, v: rows[i][s.key] || 0 })).filter((p) => p.v > 0);
        let marks = '';
        segs.forEach((p, k) => {
          const hgt = (p.v / max) * ph;
          const top = y - hgt;
          const isTop = k === segs.length - 1;
          const drawH = isTop ? hgt : Math.max(0, hgt - 2); // 2px de respiro entre segmentos
          const drawY = isTop ? top : top + 2;
          marks += isTop
            ? `<path d="${topRounded(x, drawY, bw, drawH, 4)}" fill="${p.s.color}"/>`
            : `<rect x="${x}" y="${drawY}" width="${bw}" height="${drawH}" fill="${p.s.color}"/>`;
          y = top;
        });
        g += `<g class="col" data-i="${i}"><rect class="hover-band" x="${m.left + band * i}" y="${m.top}" width="${band}" height="${ph}"/>${marks}
          <rect class="hit" x="${m.left + band * i}" y="${m.top}" width="${band}" height="${ph + m.bottom}"/></g>`;
        if (showX(i)) g += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(catLabel(c))}</text>`;
      });
      svg.insertAdjacentHTML('beforeend', g);
      el.appendChild(svg);
      el.insertAdjacentHTML('beforeend', table([opts.catHead || '', ...series.map((s) => s.label), ...(series.length > 1 ? ['Total'] : [])],
        categories.map((c, i) => [catLabel(c), ...series.map((s) => yFmt(rows[i][s.key] || 0)), ...(series.length > 1 ? [yFmt(totals[i])] : [])])));
      svg.addEventListener('mousemove', (e) => {
        const col = e.target.closest('g.col');
        if (!col) return hideTip(el);
        const i = Number(col.dataset.i);
        const cx = m.left + band * i + band / 2;
        const top = m.top + ph - (totals[i] / max) * ph;
        showTip(el, cx, top + (el.querySelector('.legend')?.offsetHeight || 0),
          `<div class="t">${esc((opts.tipTitle || catLabel)(categories[i]))}</div>`
          + [...series].reverse().map((s) => `<div class="r"><span><i style="background:${s.color}"></i>${esc(s.label)}</span><b>${esc(yFmt(rows[i][s.key] || 0))}</b></div>`).join('')
          + (series.length > 1 ? `<div class="r"><span>Total</span><b>${esc(yFmt(totals[i]))}</b></div>` : '')
          + (opts.tipExtra ? opts.tipExtra(i) : ''));
      });
      svg.addEventListener('mouseleave', () => hideTip(el));
    });
  }

  /**
   * Linha (uma série), com área suave. Valores null quebram a linha.
   * opts: { categories, catLabel, values, label, color, yMax, yFmt, height, tipTitle }
   */
  function line(el, opts) {
    const { categories, values } = opts;
    const catLabel = opts.catLabel || String;
    const yFmt = opts.yFmt || ((v) => nf.format(r1(v)));
    const H = opts.height || 220;
    const color = opts.color || 'var(--series-1)';
    if (!values.some((v) => v != null)) {
      el.innerHTML = `<div class="viz-empty">${esc(opts.empty || 'Sem dados no período.')}</div>`;
      return;
    }
    mount(el, (W) => {
      el.innerHTML = '';
      const m = { left: 40, right: 10, top: 12, bottom: 22 };
      const pw = W - m.left - m.right;
      const ph = H - m.top - m.bottom;
      const present = values.filter((v) => v != null);
      const sc = opts.yMax ? { max: opts.yMax, ticks: 4 } : niceScale(Math.max(...present), present.every(Number.isInteger));
      const max = sc.max;
      const n = categories.length;
      const xAt = (i) => m.left + (n === 1 ? pw / 2 : (pw * i) / (n - 1));
      const yAt = (v) => m.top + ph - (v / max) * ph;
      const svg = newSvg(W, H, opts.title || opts.label || 'Gráfico de linha');
      axisY(svg, { left: m.left, right: m.right, top: m.top, h: ph, max, ticks: sc.ticks, fmt: yFmt, w: W });
      // segmentos contínuos (null quebra a linha)
      const runs = [];
      let cur = [];
      values.forEach((v, i) => { if (v == null) { if (cur.length) runs.push(cur); cur = []; } else cur.push(i); });
      if (cur.length) runs.push(cur);
      let g = '';
      for (const run of runs) {
        const pts = run.map((i) => `${xAt(i)},${yAt(values[i])}`);
        if (run.length > 1) {
          g += `<path d="M${xAt(run[0])},${m.top + ph}L${pts.join('L')}L${xAt(run[run.length - 1])},${m.top + ph}Z" fill="${color}" opacity=".1"/>`;
          g += `<path d="M${pts.join('L')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
        } else {
          g += `<circle cx="${xAt(run[0])}" cy="${yAt(values[run[0]])}" r="4" fill="${color}" stroke="var(--panel)" stroke-width="2"/>`;
        }
      }
      // linha de referência (ex.: média da equipe)
      if (opts.ref != null) {
        const ry = yAt(opts.ref);
        g += `<line x1="${m.left}" x2="${W - m.right}" y1="${ry}" y2="${ry}" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="0" opacity=".55"/>`
          + `<text x="${m.left + 4}" y="${ry - 5}" text-anchor="start">${esc(opts.refLabel || '')} ${esc(yFmt(opts.ref))}</text>`;
      }
      // ponto final rotulado
      const lastI = values.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).pop();
      g += `<circle cx="${xAt(lastI)}" cy="${yAt(values[lastI])}" r="4" fill="${color}" stroke="var(--panel)" stroke-width="2"/>`;
      const showX = xLabels(n, pw);
      categories.forEach((c, i) => { if (showX(i)) g += `<text x="${xAt(i)}" y="${H - 6}" text-anchor="middle">${esc(catLabel(c))}</text>`; });
      g += `<line class="cross" x1="0" x2="0" y1="${m.top}" y2="${m.top + ph}" stroke="var(--axis)" stroke-width="1" visibility="hidden"/>
        <circle class="dot" r="5" fill="${color}" stroke="var(--panel)" stroke-width="2" visibility="hidden"/>
        <rect class="hit" x="${m.left}" y="${m.top}" width="${pw}" height="${ph}"/>`;
      svg.insertAdjacentHTML('beforeend', g);
      el.appendChild(svg);
      el.insertAdjacentHTML('beforeend', table([opts.catHead || '', opts.label || 'Valor'], categories.map((c, i) => [catLabel(c), values[i] == null ? '—' : yFmt(values[i])])));
      const cross = svg.querySelector('.cross');
      const dot = svg.querySelector('.dot');
      svg.addEventListener('mousemove', (e) => {
        const rect = svg.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.left) / pw) * (n - 1))));
        const x = xAt(i);
        cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
        if (values[i] == null) { dot.setAttribute('visibility', 'hidden'); } else {
          dot.setAttribute('cx', x); dot.setAttribute('cy', yAt(values[i])); dot.setAttribute('visibility', 'visible');
        }
        showTip(el, x, values[i] == null ? m.top + ph / 2 : yAt(values[i]),
          `<div class="t">${esc((opts.tipTitle || catLabel)(categories[i]))}</div><div class="r"><span>${esc(opts.label || '')}</span><b>${values[i] == null ? 'sem dados' : esc(yFmt(values[i]))}</b></div>${opts.tipExtra ? opts.tipExtra(i) : ''}`);
      });
      svg.addEventListener('mouseleave', () => { hideTip(el); cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
    });
  }

  /**
   * Barras horizontais (ranking). rows: [{ label, value, color?, tip? }]
   */
  function barsH(el, opts) {
    const rows = opts.rows;
    const fmt = opts.fmt || ((v) => nf.format(v));
    if (!rows.length || !rows.some((r) => r.value > 0)) {
      el.innerHTML = `<div class="viz-empty">${esc(opts.empty || 'Sem dados no período.')}</div>`;
      return;
    }
    mount(el, (W) => {
      el.innerHTML = '';
      const rowH = 34;
      const labelW = Math.min(140, Math.round(W * 0.32));
      const valueW = 52;
      const H = rows.length * rowH + 4;
      const pw = W - labelW - valueW - 8;
      const max = Math.max(...rows.map((r) => r.value));
      const svg = newSvg(W, H, opts.title || 'Ranking');
      let g = `<line x1="${labelW}" x2="${labelW}" y1="0" y2="${H}" stroke="var(--axis)" stroke-width="1" shape-rendering="crispEdges"/>`;
      rows.forEach((r, i) => {
        const y = i * rowH + 7;
        const bh = 20;
        const w = max ? (r.value / max) * pw : 0;
        const label = r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label;
        g += `<g class="col" data-i="${i}"><rect class="hover-band" x="0" y="${i * rowH}" width="${W}" height="${rowH}"/>
          <text x="${labelW - 8}" y="${y + 14}" text-anchor="end" style="fill:var(--text);font-size:12px">${esc(label)}</text>
          <path d="${rightRounded(labelW, y, w, bh, 4)}" fill="${r.color || 'var(--series-1)'}"/>
          <text class="lbl-val" x="${labelW + w + 6}" y="${y + 14}" style="font-size:12px">${esc(fmt(r.value))}</text>
          <rect class="hit" x="0" y="${i * rowH}" width="${W}" height="${rowH}"/></g>`;
      });
      svg.insertAdjacentHTML('beforeend', g);
      el.appendChild(svg);
      el.insertAdjacentHTML('beforeend', table([opts.catHead || '', opts.valueHead || 'Valor'], rows.map((r) => [r.label, fmt(r.value)])));
      if (rows.some((r) => r.href)) {
        svg.style.cursor = 'pointer';
        svg.addEventListener('click', (e) => {
          const col = e.target.closest('g.col');
          const r = col && rows[Number(col.dataset.i)];
          if (r?.href) location.href = r.href;
        });
      }
      if (rows.some((r) => r.tip)) {
        svg.addEventListener('mousemove', (e) => {
          const col = e.target.closest('g.col');
          if (!col) return hideTip(el);
          const i = Number(col.dataset.i);
          const r = rows[i];
          showTip(el, labelW + Math.max(60, (max ? (r.value / max) * pw : 0) / 2), i * rowH + 6, `<div class="t">${esc(r.label)}</div>${r.tip}`);
        });
        svg.addEventListener('mouseleave', () => hideTip(el));
      }
    });
  }

  return { columns, line, barsH };
})();
