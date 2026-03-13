/* =============================================================
   UniMap — D3.js v7 network topology visualisation
   ============================================================= */

"use strict";

// ----------------------------------------------------------------
// Config
// ----------------------------------------------------------------
const API = "/api";
let REFRESH_MS = 30_000;

// Demo mode: set window.DEMO_MODE = true and window.DEMO_DATA = fn before loading this script
const IS_DEMO = !!window.DEMO_MODE;

// ----------------------------------------------------------------
// Visual constants
// ----------------------------------------------------------------
const NODE_COLORS = {
  gateway:        "#ff6b35",
  switch:         "#ffd166",
  ap:             "#06d6a0",
  client_group:   "#4361ee",
  wireless_client:"#4cc9f0",
  wired_client:   "#a78bfa",
  unknown:        "#4a5568",
};

const NODE_RADII = {
  gateway:        40,
  switch:         28,
  ap:             22,
  client_group:   18,
  wireless_client: 8,
  wired_client:    8,
};

// Y-level for hierarchy force (0 = top)
const NODE_LEVEL = {
  gateway:        0,
  switch:         1,
  ap:             2,
  client_group:   3,
  wireless_client: 4,
  wired_client:   4,
};

// Icon inside each node (Unicode / text)
const NODE_ICONS = {
  gateway:        "⬡",
  switch:         "⊞",
  ap:             "⊕",
  client_group:   "◉",
  wireless_client:"◦",
  wired_client:   "◦",
};

const LINK_COLORS = {
  uplink:       "#63b3ed",
  client_group: "#4361ee",
  wireless:     "#4cc9f0",
  wired:        "#a78bfa",
};

// ----------------------------------------------------------------
// State
// ----------------------------------------------------------------
let topology    = null;      // last fetched topology
let expandedSet = new Set(); // group IDs currently expanded
let selected    = null;      // selected node id
let simulation  = null;
let refreshTimer = null;

// D3 layer references
let svgRoot, zoomGroup, zoomBehaviour;
let linkLayer, particleLayer, nodeLayer, labelLayer;

// Particle system
let particles     = [];
let particleIdSeq = 0;
let particleTimer = null;

// ----------------------------------------------------------------
// Utility: formatting
// ----------------------------------------------------------------
function fmtBytes(n, d = 1) {
  if (!n || n === 0) return "0 B";
  const u = ["B","KB","MB","GB","TB"];
  const i = Math.floor(Math.log(n) / Math.log(1024));
  return (n / Math.pow(1024, i)).toFixed(d) + " " + u[Math.min(i, 4)];
}

function fmtRate(bytesPerSec) {
  if (!bytesPerSec) return "0 bps";
  const bps = bytesPerSec * 8;
  if (bps < 1e3) return bps.toFixed(0) + " bps";
  if (bps < 1e6) return (bps / 1e3).toFixed(1) + " Kbps";
  if (bps < 1e9) return (bps / 1e6).toFixed(1) + " Mbps";
  return (bps / 1e9).toFixed(2) + " Gbps";
}

function fmtUptime(s) {
  if (!s) return "—";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtSignal(dbm) {
  if (dbm == null) return "—";
  return `${dbm} dBm`;
}

function signalPct(dbm) {
  // −100 dBm = 0%, −50 dBm = 100%
  if (dbm == null) return 0;
  return Math.max(0, Math.min(100, (dbm + 100) * 2));
}

function signalColor(pct) {
  if (pct >= 66) return "#06d6a0";
  if (pct >= 33) return "#ffd166";
  return "#fc8181";
}

function radioLabel(r) {
  if (!r) return "";
  const map = { ng: "2.4 GHz", na: "5 GHz", "6e": "6 GHz" };
  return map[r] || r;
}

function timeAgo(ts) {
  if (!ts) return "—";
  const s = Math.floor(Date.now() / 1000) - ts;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s/60)}m ago`;
  if (s < 86400) return `${Math.floor(s/3600)}h ago`;
  return `${Math.floor(s/86400)}d ago`;
}

// ----------------------------------------------------------------
// Build the graph from raw topology + expandedSet
// ----------------------------------------------------------------
function buildGraph(topo) {
  const nodes = [];
  const links = [];
  const idSet = new Set();

  // Infrastructure devices
  topo.nodes.forEach(n => {
    nodes.push({ ...n });
    idSet.add(n.id);
  });

  // Infrastructure links
  topo.links.forEach(l => {
    links.push({ ...l });
  });

  // Expand client groups that are open
  topo.nodes.filter(n => n.type === "client_group").forEach(group => {
    if (!expandedSet.has(group.id)) return;

    const clientList = (topo.clients || []).filter(c => {
      const pm = (c.ap_mac || c.sw_mac || "").toLowerCase();
      return pm === group.parent_mac;
    });

    clientList.forEach(c => {
      const cid = c.mac.toLowerCase();
      if (idSet.has(cid)) return;
      const node = {
        id: cid,
        mac: c.mac.toLowerCase(),
        name: c.name || c.hostname || c.mac,
        hostname: c.hostname || "",
        type: c.is_wired ? "wired_client" : "wireless_client",
        ip: c.ip || "",
        oui: c.oui || "",
        is_wired: c.is_wired,
        essid: c.essid || "",
        radio: c.radio || "",
        signal: c.signal,
        tx_bytes_r: c.tx_bytes_r || 0,
        rx_bytes_r: c.rx_bytes_r || 0,
        tx_bytes: c.tx_bytes || 0,
        rx_bytes: c.rx_bytes || 0,
        tx_rate: c.tx_rate || 0,
        rx_rate: c.rx_rate || 0,
        uptime: c.uptime || 0,
        sw_port: c.sw_port,
        network: c.network || "",
        _parentGroup: group.id,
      };
      nodes.push(node);
      idSet.add(cid);
      links.push({
        id: `${group.id}__${cid}`,
        source: group.id,
        target: cid,
        link_type: c.is_wired ? "wired" : "wireless",
        tx_bytes_r: c.tx_bytes_r || 0,
        rx_bytes_r: c.rx_bytes_r || 0,
      });
    });
  });

  return { nodes, links };
}

// ----------------------------------------------------------------
// SVG + Zoom init (run once)
// ----------------------------------------------------------------
function initSVG() {
  const el = document.getElementById("diagram");
  const W = el.clientWidth, H = el.clientHeight;

  svgRoot = d3.select("#diagram")
    .append("svg")
    .attr("width", "100%")
    .attr("height", "100%");

  // Arrow markers
  const defs = svgRoot.append("defs");
  Object.entries(LINK_COLORS).forEach(([type, color]) => {
    defs.append("marker")
      .attr("id", `arrow-${type}`)
      .attr("viewBox", "0 -4 8 8")
      .attr("refX", 8).attr("refY", 0)
      .attr("markerWidth", 6).attr("markerHeight", 6)
      .attr("orient", "auto")
      .append("path")
        .attr("d", "M0,-4L8,0L0,4")
        .attr("fill", color)
        .attr("fill-opacity", 0.7);
  });

  zoomBehaviour = d3.zoom()
    .scaleExtent([0.05, 5])
    .on("zoom", e => zoomGroup.attr("transform", e.transform));

  svgRoot.call(zoomBehaviour);

  zoomGroup    = svgRoot.append("g").attr("class", "zoom-group");
  linkLayer    = zoomGroup.append("g").attr("class", "link-layer");
  particleLayer= zoomGroup.append("g").attr("class", "particle-layer");
  nodeLayer    = zoomGroup.append("g").attr("class", "node-layer");
  labelLayer   = zoomGroup.append("g").attr("class", "label-layer");

  // Initial transform: centre the graph
  svgRoot.call(
    zoomBehaviour.transform,
    d3.zoomIdentity.translate(W / 2, H / 2.2).scale(0.9)
  );

  return { W, H };
}

// ----------------------------------------------------------------
// Simulation
// ----------------------------------------------------------------
function setupSimulation(nodes, links, W, H) {
  const LEVEL_Y = {
    gateway:        -H * 0.38,
    switch:         -H * 0.18,
    ap:              H * 0.04,
    client_group:    H * 0.24,
    wireless_client: H * 0.42,
    wired_client:    H * 0.42,
    unknown:         0,
  };

  if (simulation) simulation.stop();

  simulation = d3.forceSimulation(nodes)
    .force("link", d3.forceLink(links)
      .id(d => d.id)
      .distance(d => {
        const tt = d.target?.type || "";
        if (tt === "client_group")    return 90;
        if (tt === "wireless_client" || tt === "wired_client") return 55;
        if (tt === "ap")              return 130;
        return 160;
      })
      .strength(0.8)
    )
    .force("charge", d3.forceManyBody()
      .strength(d => {
        if (d.type === "gateway")        return -1200;
        if (d.type === "switch")         return -700;
        if (d.type === "ap")             return -500;
        if (d.type === "client_group")   return -300;
        return -150;
      })
    )
    .force("center", d3.forceCenter(0, 0).strength(0.05))
    .force("y", d3.forceY(d => LEVEL_Y[d.type] ?? 0).strength(0.65))
    .force("x", d3.forceX(0).strength(0.04))
    .force("collide", d3.forceCollide()
      .radius(d => {
        // Extra radius to prevent label text from overlapping between nodes
        if (d.type === "gateway")        return 75;
        if (d.type === "switch")         return 62;
        if (d.type === "ap")             return 58;
        if (d.type === "client_group")   return 44;
        return 22;
      })
      .strength(0.92)
    )
    .alphaDecay(0.045)   // settles in ~2 s instead of ~4 s
    .alphaMin(0.001)
    .velocityDecay(0.45);

  return simulation;
}

// ----------------------------------------------------------------
// Render links
// ----------------------------------------------------------------
function renderLinks(links) {
  const sel = linkLayer.selectAll(".link")
    .data(links, d => d.id);

  sel.exit().remove();

  const enter = sel.enter().append("line")
    .attr("class", "link")
    .attr("stroke-linecap", "round");

  sel.merge(enter)
    .attr("stroke", d => LINK_COLORS[d.link_type] || "#63b3ed")
    .attr("stroke-width", d => {
      const rate = (d.tx_bytes_r || 0) + (d.rx_bytes_r || 0);
      return Math.max(1, Math.min(6, 1.2 + rate / 5e6));
    })
    .attr("marker-end", d => `url(#arrow-${d.link_type || "uplink"})`);
}

// ----------------------------------------------------------------
// Render nodes
// ----------------------------------------------------------------
function renderNodes(nodes) {
  // Node groups
  const sel = nodeLayer.selectAll(".node-g")
    .data(nodes, d => d.id);

  sel.exit().remove();

  const enter = sel.enter().append("g")
    .attr("class", "node-g")
    .call(d3.drag()
      .on("start", onDragStart)
      .on("drag",  onDrag)
      .on("end",   onDragEnd)
    )
    .on("click",     onNodeClick)
    .on("mouseenter",onNodeEnter)
    .on("mouseleave",onNodeLeave);

  // Circle
  enter.append("circle")
    .attr("class", "node-circle")
    .attr("stroke", d => d.state === 0 ? "#4a5568" : (NODE_COLORS[d.type] || "#63b3ed"));

  // Icon text
  enter.append("text")
    .attr("class", "node-icon");

  const merged = sel.merge(enter);

  merged.select("circle")
    .attr("r", d => NODE_RADII[d.type] ?? 12)
    .attr("fill", d => {
      if (d.state === 0) return "#1a2033";
      const c = NODE_COLORS[d.type] || "#63b3ed";
      return hexToRgba(c, 0.18);
    })
    .attr("stroke", d => {
      if (d.state === 0) return "#4a5568";
      return selected === d.id
        ? (NODE_COLORS[d.type] || "#63b3ed")
        : hexToRgba(NODE_COLORS[d.type] || "#63b3ed", 0.7);
    })
    .classed("selected", d => d.id === selected);

  merged.select(".node-icon")
    .attr("font-size", d => {
      const r = NODE_RADII[d.type] ?? 12;
      return (r * 0.65) + "px";
    })
    .attr("fill", d => d.state === 0 ? "#4a5568" : (NODE_COLORS[d.type] || "#63b3ed"))
    .text(d => {
      if (d.type === "client_group") return d.num_sta;
      return NODE_ICONS[d.type] || "◎";
    });
}

// ----------------------------------------------------------------
// Render labels
// ----------------------------------------------------------------
function renderLabels(nodes) {
  const sel = labelLayer.selectAll(".label-g")
    .data(nodes, d => d.id);

  sel.exit().remove();

  const enter = sel.enter().append("g")
    .attr("class", "label-g")
    .style("pointer-events", "none");

  enter.append("text").attr("class", "node-label").attr("y", 0);
  enter.append("text").attr("class", "node-sublabel").attr("y", 14);

  const merged = sel.merge(enter);

  merged.select(".node-label")
    .text(d => {
      if (d.type === "wireless_client" || d.type === "wired_client") return "";
      const max = 20;
      return d.name && d.name.length > max ? d.name.slice(0, max) + "…" : (d.name || "");
    });

  merged.select(".node-sublabel")
    .text(d => {
      if (d.type === "gateway" || d.type === "switch" || d.type === "ap") {
        return d.model_name || d.model || "";
      }
      if (d.type === "client_group") {
        const p = d.wired_count > 0 && d.wireless_count > 0
          ? `${d.wired_count}w ${d.wireless_count}📶`
          : "";
        return p;
      }
      return "";
    });
}

// ----------------------------------------------------------------
// Tick: update positions
// ----------------------------------------------------------------
function onTick() {
  linkLayer.selectAll(".link")
    .attr("x1", d => d.source.x ?? 0)
    .attr("y1", d => d.source.y ?? 0)
    .attr("x2", d => {
      // Shorten line so it stops at the target node edge
      const dx = (d.target.x ?? 0) - (d.source.x ?? 0);
      const dy = (d.target.y ?? 0) - (d.source.y ?? 0);
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const r = (NODE_RADII[d.target.type] ?? 12) + 4;
      return (d.target.x ?? 0) - (dx / dist) * r;
    })
    .attr("y2", d => {
      const dx = (d.target.x ?? 0) - (d.source.x ?? 0);
      const dy = (d.target.y ?? 0) - (d.source.y ?? 0);
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const r = (NODE_RADII[d.target.type] ?? 12) + 4;
      return (d.target.y ?? 0) - (dy / dist) * r;
    });

  nodeLayer.selectAll(".node-g")
    .attr("transform", d => `translate(${d.x ?? 0},${d.y ?? 0})`);

  labelLayer.selectAll(".label-g")
    .attr("transform", d => {
      const r = (NODE_RADII[d.type] ?? 12);
      return `translate(${d.x ?? 0},${(d.y ?? 0) + r + 13})`;
    });
}

// ----------------------------------------------------------------
// Particle animation
// ----------------------------------------------------------------
function startParticles(links) {
  if (particleTimer) particleTimer.stop();
  particles = [];

  particleTimer = d3.timer(() => {
    const simLinks = links.filter(l => l.source?.x != null);

    // Spawn new particles based on traffic
    simLinks.forEach(link => {
      const rate = (link.tx_bytes_r || 0) + (link.rx_bytes_r || 0);
      if (rate <= 0) return;
      // spawn probability proportional to rate, capped
      const prob = Math.min(0.35, rate / 10e6);
      if (Math.random() < prob) {
        particles.push({
          id: particleIdSeq++,
          link,
          t: 0,
          speed: 0.006 + Math.random() * 0.009,
          r: link.link_type === "uplink" ? 2.5 : 2,
          color: LINK_COLORS[link.link_type] || "#63b3ed",
        });
      }
    });

    // Advance + prune
    particles.forEach(p => { p.t += p.speed; });
    particles = particles.filter(p => p.t < 1);
    if (particles.length > 400) particles = particles.slice(-400);

    // Render
    const p = particleLayer.selectAll(".particle")
      .data(particles, d => d.id);

    p.enter().append("circle")
      .attr("class", "particle")
      .attr("r", d => d.r)
      .attr("fill", d => d.color);

    particleLayer.selectAll(".particle")
      .attr("cx", d => {
        const sx = d.link.source.x ?? 0, tx = d.link.target.x ?? 0;
        return sx + (tx - sx) * d.t;
      })
      .attr("cy", d => {
        const sy = d.link.source.y ?? 0, ty = d.link.target.y ?? 0;
        return sy + (ty - sy) * d.t;
      });

    p.exit().remove();
  });
}

// ----------------------------------------------------------------
// Drag handlers
// ----------------------------------------------------------------
function onDragStart(event, d) {
  if (!event.active) simulation.alphaTarget(0.3).restart();
  d.fx = d.x; d.fy = d.y;
}
function onDrag(event, d) {
  d.fx = event.x; d.fy = event.y;
}
function onDragEnd(event, d) {
  if (!event.active) simulation.alphaTarget(0);
  d.fx = null; d.fy = null;
}

// ----------------------------------------------------------------
// Tooltip
// ----------------------------------------------------------------
const tooltip = document.getElementById("tooltip");

function onNodeEnter(event, d) {
  let html = `<div class="tt-name">${d.name || "—"}</div>`;

  if (d.type === "gateway" || d.type === "switch" || d.type === "ap") {
    html += row("IP",     d.ip || "—");
    html += row("Status", d.state === 1 ? "Online" : "Offline");
    html += row("Clients",d.num_sta ?? "—");
    if (d.type !== "gateway") {
      html += row("↑",  fmtRate(d.tx_bytes_r));
      html += row("↓",  fmtRate(d.rx_bytes_r));
    }
  } else if (d.type === "client_group") {
    html += row("Clients", d.num_sta);
    html += row("Wired",   d.wired_count);
    html += row("Wireless",d.wireless_count);
    html += row("↑",       fmtRate(d.tx_bytes_r));
    html += row("↓",       fmtRate(d.rx_bytes_r));
    html += `<div style="font-size:10px;color:var(--text-muted);margin-top:6px">Click to expand / collapse</div>`;
  } else {
    html += row("IP",      d.ip || "—");
    html += row("Type",    d.is_wired ? "Wired" : "Wireless");
    if (!d.is_wired) {
      html += row("SSID",  d.essid || "—");
      html += row("Signal",fmtSignal(d.signal));
    }
    html += row("↑",  fmtRate(d.tx_bytes_r));
    html += row("↓",  fmtRate(d.rx_bytes_r));
  }

  tooltip.innerHTML = html;
  tooltip.classList.add("visible");
  moveTooltip(event);
}

function onNodeLeave() {
  tooltip.classList.remove("visible");
}

function moveTooltip(event) {
  const x = event.clientX + 14;
  const y = event.clientY - 10;
  const pw = tooltip.offsetWidth, ph = tooltip.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  tooltip.style.left = (x + pw > vw ? x - pw - 20 : x) + "px";
  tooltip.style.top  = (y + ph > vh ? y - ph      : y) + "px";
}

function row(label, val) {
  return `<div class="tt-row"><span>${label}</span><span>${val}</span></div>`;
}

// ----------------------------------------------------------------
// Node click: toggle client groups, open detail panel
// ----------------------------------------------------------------
function onNodeClick(event, d) {
  event.stopPropagation();

  if (d.type === "client_group") {
    // Toggle expansion
    if (expandedSet.has(d.id)) {
      expandedSet.delete(d.id);
    } else {
      expandedSet.add(d.id);
    }
    selected = d.id;
    redraw();
    return;
  }

  selected = d.id;
  // Update circle stroke via re-render
  nodeLayer.selectAll(".node-circle")
    .attr("stroke", n => {
      if (n.state === 0) return "#4a5568";
      return n.id === selected
        ? (NODE_COLORS[n.type] || "#63b3ed")
        : hexToRgba(NODE_COLORS[n.type] || "#63b3ed", 0.7);
    })
    .classed("selected", n => n.id === selected);

  openDetailPanel(d);
}

// (click.deselect is attached inside init() after svgRoot is created)

// ----------------------------------------------------------------
// Detail panel
// ----------------------------------------------------------------
function openDetailPanel(d) {
  const panel = document.getElementById("detail-panel");
  const dot   = document.getElementById("panel-type-dot");
  const name  = document.getElementById("panel-name");
  const body  = document.getElementById("panel-body");

  dot.style.background  = NODE_COLORS[d.type] || "#63b3ed";
  name.textContent = d.name || "Unknown";
  body.innerHTML = buildPanelHTML(d);
  panel.classList.add("open");
}

function closeDetailPanel() {
  document.getElementById("detail-panel").classList.remove("open");
}

function buildPanelHTML(d) {
  const type = d.type;

  if (type === "gateway" || type === "switch" || type === "ap") {
    return buildDevicePanel(d);
  }
  if (type === "client_group") {
    return buildGroupPanel(d);
  }
  if (type === "wireless_client" || type === "wired_client") {
    return buildClientPanel(d);
  }
  return `<div class="panel-section"><p style="color:var(--text-dim)">No details available.</p></div>`;
}

function buildDevicePanel(d) {
  const online  = d.state === 1;
  const badge   = `<span class="status-badge ${online ? "online" : "offline"}">${online ? "● Online" : "○ Offline"}</span>`;
  const maxRate = Math.max(d.tx_bytes_r || 0, d.rx_bytes_r || 0) || 1;

  let html = section("Overview",
    grid([
      item("Status",   badge, true),
      item("Model",    d.model_name || d.model || "—"),
      item("IP",       d.ip || "—"),
      item("MAC",      d.mac || "—", false, true),
      item("Firmware", d.version || "—"),
      item("Uptime",   fmtUptime(d.uptime)),
      item("Clients",  d.num_sta ?? "—"),
    ])
  );

  html += section("Live Traffic",
    trafficBar("TX", d.tx_bytes_r, maxRate, "tx") +
    trafficBar("RX", d.rx_bytes_r, maxRate, "rx")
  );

  if (d.type === "ap" && d.radios && d.radios.length) {
    let rows = d.radios.map(r =>
      `<tr>
        <td>${radioLabel(r.radio) || r.radio}</td>
        <td>ch ${r.channel ?? "—"}</td>
        <td>${r.num_sta ?? "—"}</td>
        <td>${fmtRate(r.tx_bytes_r)}</td>
      </tr>`
    ).join("");
    html += section("Radio Table",
      `<div class="client-table-wrap"><table class="client-table">
        <thead><tr><th>Band</th><th>Channel</th><th>Clients</th><th>TX</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    );
  }

  if ((d.type === "switch" || d.type === "gateway") && d.port_count > 0) {
    html += section("Ports",
      grid([
        item("Total Ports",  d.port_count),
        item("Active Ports", d.active_ports),
      ])
    );
  }

  if (d.cpu !== undefined || d.mem !== undefined) {
    html += section("System",
      grid([
        item("CPU", d.cpu != null ? `${d.cpu}%` : "—"),
        item("RAM", d.mem != null ? `${d.mem}%` : "—"),
      ])
    );
  }

  return html;
}

function buildGroupPanel(d) {
  const expanded = expandedSet.has(d.id);
  let html = section("Client Group",
    grid([
      item("Total",    d.num_sta),
      item("Wired",    d.wired_count ?? "—"),
      item("Wireless", d.wireless_count ?? "—"),
      item("↑ TX",     fmtRate(d.tx_bytes_r)),
      item("↓ RX",     fmtRate(d.rx_bytes_r)),
    ])
  );

  html += `<div class="panel-section">
    <button onclick="toggleGroupFromPanel('${d.id}')" style="
      background:var(--surface-light);border:1px solid var(--border);border-radius:8px;
      color:var(--accent);padding:7px 14px;cursor:pointer;font-size:12px;width:100%
    ">${expanded ? "▲ Collapse individual clients" : "▼ Expand individual clients"}</button>
  </div>`;

  if (d.clients && d.clients.length) {
    const rows = [...d.clients].sort((a,b) => (b.tx_bytes_r||0)+(b.rx_bytes_r||0) - ((a.tx_bytes_r||0)+(a.rx_bytes_r||0)))
      .map(c => {
        const sig = signalPct(c.signal);
        const sigBar = c.is_wired ? "wired" :
          `<span class="signal-bar"><span class="signal-fill" style="width:${sig}%;background:${signalColor(sig)}"></span></span>`;
        return `<tr>
          <td title="${c.mac}">${c.name || c.hostname || c.mac}</td>
          <td>${c.ip || "—"}</td>
          <td>${fmtRate((c.tx_bytes_r||0) + (c.rx_bytes_r||0))}</td>
          <td>${sigBar}</td>
        </tr>`;
      }).join("");
    html += section("Clients",
      `<div class="client-table-wrap"><table class="client-table">
        <thead><tr><th>Name</th><th>IP</th><th>Rate</th><th>Signal</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    );
  }

  return html;
}

function buildClientPanel(d) {
  const sig = signalPct(d.signal);
  const maxRate = Math.max(d.tx_bytes_r || 0, d.rx_bytes_r || 0) || 1;

  let html = section("Client",
    grid([
      item("Name",    d.name || d.hostname || "—"),
      item("IP",      d.ip || "—"),
      item("MAC",     d.mac || "—", false, true),
      item("Vendor",  d.oui || "—"),
      item("Network", d.network || "—"),
      item("Uptime",  fmtUptime(d.uptime)),
    ])
  );

  if (!d.is_wired) {
    html += section("Wireless",
      grid([
        item("SSID",   d.essid || "—"),
        item("Band",   radioLabel(d.radio) || "—"),
        item("Signal", fmtSignal(d.signal)),
        item("TX Rate",fmtRate(d.tx_rate)),
        item("RX Rate",fmtRate(d.rx_rate)),
      ])
    );
  } else {
    html += section("Connection",
      grid([
        item("Type",     "Wired"),
        item("Port",     d.sw_port != null ? `Port ${d.sw_port}` : "—"),
      ])
    );
  }

  html += section("Data",
    trafficBar("TX", d.tx_bytes_r, maxRate, "tx") +
    trafficBar("RX", d.rx_bytes_r, maxRate, "rx") +
    grid([
      item("Total ↑", fmtBytes(d.tx_bytes)),
      item("Total ↓", fmtBytes(d.rx_bytes)),
    ])
  );

  return html;
}

// Panel helpers
function section(title, content) {
  return `<div class="panel-section">
    <div class="panel-section-title">${title}</div>
    ${content}
  </div>`;
}

function grid(items) {
  return `<div class="info-grid">${items.join("")}</div>`;
}

function item(label, value, fullWidth = false, mono = false) {
  const cls = fullWidth ? "info-item full" : "info-item";
  const style = mono ? "font-family:monospace;font-size:11px" : "";
  return `<div class="${cls}">
    <div class="ii-label">${label}</div>
    <div class="ii-value" style="${style}">${value}</div>
  </div>`;
}

function trafficBar(label, rate, maxRate, cls) {
  const pct = Math.max(0, Math.min(100, ((rate || 0) / maxRate) * 100));
  return `<div class="traffic-row">
    <span class="tl">${label}</span>
    <div class="traffic-bar-bg">
      <div class="traffic-bar ${cls}" style="width:${pct}%"></div>
    </div>
    <span class="traffic-val">${fmtRate(rate)}</span>
  </div>`;
}

// Called from inline onclick in the group panel
window.toggleGroupFromPanel = function(gid) {
  if (expandedSet.has(gid)) {
    expandedSet.delete(gid);
  } else {
    expandedSet.add(gid);
  }
  redraw();
  // Re-open panel with updated button label
  const node = getCurrentNodes().find(n => n.id === gid);
  if (node) openDetailPanel(node);
};

function getCurrentNodes() {
  return nodeLayer ? nodeLayer.selectAll(".node-g").data() : [];
}

// ----------------------------------------------------------------
// Zoom controls
// ----------------------------------------------------------------
document.getElementById("zoom-in") .addEventListener("click", () => svgRoot.transition().call(zoomBehaviour.scaleBy, 1.4));
document.getElementById("zoom-out").addEventListener("click", () => svgRoot.transition().call(zoomBehaviour.scaleBy, 0.7));
document.getElementById("zoom-fit").addEventListener("click", fitGraph);

function fitGraph() {
  const el = document.getElementById("diagram");
  const W = el.clientWidth, H = el.clientHeight;
  const nodes = nodeLayer.selectAll(".node-g").data();
  if (!nodes.length) return;

  const xs = nodes.map(n => n.x ?? 0);
  const ys = nodes.map(n => n.y ?? 0);
  const x0 = Math.min(...xs) - 60, x1 = Math.max(...xs) + 60;
  const y0 = Math.min(...ys) - 60, y1 = Math.max(...ys) + 60;
  const scale = Math.min(W / (x1 - x0), H / (y1 - y0), 2) * 0.9;
  const tx = W / 2 - scale * (x0 + x1) / 2;
  const ty = H / 2 - scale * (y0 + y1) / 2;

  svgRoot.transition().duration(600).call(
    zoomBehaviour.transform,
    d3.zoomIdentity.translate(tx, ty).scale(scale)
  );
}

// ----------------------------------------------------------------
// Header button
// ----------------------------------------------------------------
document.getElementById("refresh-btn").addEventListener("click", () => {
  fetchAndRender(true);
});

document.getElementById("panel-close").addEventListener("click", () => {
  closeDetailPanel();
  selected = null;
});

// ----------------------------------------------------------------
// Full redraw with current topology
// ----------------------------------------------------------------
let _lastNodeSignature = null;

function redraw() {
  if (!topology) return;
  const el = document.getElementById("diagram");
  const W = el.clientWidth, H = el.clientHeight;

  const { nodes, links } = buildGraph(topology);

  // Topology signature: sorted node IDs — changes when nodes are added/removed
  const sig = nodes.map(n => n.id).sort().join("|");
  const topologyChanged = sig !== _lastNodeSignature;
  _lastNodeSignature = sig;

  if (simulation && !topologyChanged) {
    // ---- Incremental update: patch traffic rates without restarting ----
    const simNodeMap = Object.fromEntries(simulation.nodes().map(n => [n.id, n]));
    nodes.forEach(n => {
      const sn = simNodeMap[n.id];
      if (!sn) return;
      sn.tx_bytes_r = n.tx_bytes_r;
      sn.rx_bytes_r = n.rx_bytes_r;
      sn.num_sta    = n.num_sta;
      sn.cpu        = n.cpu;
      sn.mem        = n.mem;
      sn.state      = n.state;
      if (n.clients) sn.clients = n.clients;
    });
    simulation.force("link").links().forEach(l => {
      const nl = links.find(x => x.id === l.id);
      if (nl) { l.tx_bytes_r = nl.tx_bytes_r; l.rx_bytes_r = nl.rx_bytes_r; }
    });
    const sNodes = simulation.nodes();
    const sLinks = simulation.force("link").links();
    renderLinks(sLinks);
    renderNodes(sNodes);
    // No need to re-render labels or restart particles
    return;
  }

  // ---- Full restart: topology structure changed ----
  const posMap = {};
  if (simulation) {
    simulation.nodes().forEach(n => { posMap[n.id] = { x: n.x, y: n.y }; });
  }
  nodes.forEach(n => {
    if (posMap[n.id]) { n.x = posMap[n.id].x; n.y = posMap[n.id].y; n.vx = 0; n.vy = 0; }
  });

  setupSimulation(nodes, links, W, H).on("tick", onTick);

  renderLinks(links);
  renderNodes(nodes);
  renderLabels(nodes);
  startParticles(links);
}

// ----------------------------------------------------------------
// Fetch + render
// ----------------------------------------------------------------
let isFirstLoad = true;

async function fetchAndRender(manual = false) {
  const btn = document.getElementById("refresh-btn");
  if (manual) btn.classList.add("spinning");

  try {
    if (IS_DEMO) {
      topology = window.DEMO_DATA();
    } else {
      const resp = await fetch(`${API}/topology`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      topology = await resp.json();
    }

    updateHeader(topology.stats || {});
    hideError();

    if (isFirstLoad) {
      hideLoading();
      isFirstLoad = false;
    }

    redraw();
  } catch (err) {
    console.error("Fetch error:", err);
    showError(`Could not reach the backend: ${err.message}`);
    if (isFirstLoad) {
      document.getElementById("loading-msg").textContent =
        "Cannot connect — check your .env and that the backend is running.";
    }
  } finally {
    if (manual) btn.classList.remove("spinning");
  }
}

async function loadConfig() {
  if (IS_DEMO) { REFRESH_MS = 5000; return; }
  try {
    const resp = await fetch(`${API}/config`);
    if (resp.ok) {
      const cfg = await resp.json();
      REFRESH_MS = cfg.refresh_interval_ms || REFRESH_MS;
    }
  } catch (_) { /* non-fatal */ }
}

function updateHeader(stats) {
  const dot  = document.getElementById("status-dot");
  const txt  = document.getElementById("status-text");
  dot.className = "online";
  txt.textContent = "Connected";

  document.getElementById("hdr-devices").textContent = stats.num_devices ?? "—";
  document.getElementById("hdr-clients").textContent = stats.num_clients ?? "—";

  const wanPill = document.getElementById("hdr-wan-pill");
  if (stats.wan_tx_bytes_r || stats.wan_rx_bytes_r) {
    wanPill.style.display = "";
    document.getElementById("hdr-wan-tx").textContent = fmtRate(stats.wan_tx_bytes_r);
    document.getElementById("hdr-wan-rx").textContent = fmtRate(stats.wan_rx_bytes_r);
  }

  document.getElementById("last-updated").textContent =
    "Updated " + new Date().toLocaleTimeString();
}

function hideLoading() {
  document.getElementById("loading").classList.add("hidden");
}

function showError(msg) {
  const el = document.getElementById("error-banner");
  el.textContent = msg;
  el.classList.add("visible");
  const dot = document.getElementById("status-dot");
  dot.className = "offline";
  document.getElementById("status-text").textContent = "Error";
}

function hideError() {
  document.getElementById("error-banner").classList.remove("visible");
}

// ----------------------------------------------------------------
// Colour helper
// ----------------------------------------------------------------
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

// ----------------------------------------------------------------
// Boot
// ----------------------------------------------------------------
(async function init() {
  const { W, H } = initSVG();

  // Click on SVG background = deselect (node clicks call stopPropagation)
  svgRoot.on("click.deselect", () => {
    selected = null;
    closeDetailPanel();
    nodeLayer.selectAll(".node-circle").classed("selected", false);
  });

  await loadConfig();
  await fetchAndRender();

  // Auto-refresh
  refreshTimer = setInterval(fetchAndRender, REFRESH_MS);
})();
