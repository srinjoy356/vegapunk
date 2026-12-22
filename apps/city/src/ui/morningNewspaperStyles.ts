/** Exact retro broadsheet stylesheet matching morning-newspaper.html from the design zip, plus delivery stage animations. */
export const MORNING_NEWSPAPER_CSS = `@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+Display:wdth,wght@62.5,800&display=swap');
@import url('https://fonts.googleapis.com/css2?family=Roboto+Condensed:wght@400;700&display=swap');
@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@900&family=Oswald:wght@500;700&family=PT+Serif:ital,wght@0,400;0,700;1,400&display=swap');
.mnp{background:#d9cfb8;color:#231d16;font:13px/1.35 'PT Serif',Georgia,serif;container-type:inline-size;width:100%}
.mnp *{box-sizing:border-box;margin:0;padding:0}
.mnp .sheet{width:1024px;margin:auto;padding:24px 32px;background:radial-gradient(ellipse at center,#f6efdc 55%,#e8dcbd);zoom:min(1,calc(100cqw / 1024px))}
.mnp h1,.mnp .kicker{font-family:'Playfair Display',serif;font-weight:900;text-align:center}
.mnp h1{font-size:82px;line-height:1.05;white-space:nowrap;font-variant:small-caps}
.mnp .kicker{font-size:18px;letter-spacing:2px}
.mnp .orn{display:flex;justify-content:center;align-items:center;gap:12px;font-size:22px}
.mnp .orn img{height:38px}
.mnp h2,.mnp h3,.mnp h4,.mnp nav,.mnp .dateline,.mnp dl,.mnp button,.mnp summary,.mnp .stamp,.mnp footer,.mnp .bar span,.mnp small,.mnp .btn-link{font-family:Oswald,'Arial Narrow',sans-serif}
.mnp .sub{text-align:center;font-style:italic;font-size:17px}
.mnp .dateline,.mnp nav{display:flex;justify-content:space-between;border-top:3px double;padding:6px 12px;margin-top:8px;font-size:15px}
.mnp nav{justify-content:center;gap:38px;border-top-width:1px;border-bottom:3px double;margin:0}
.mnp a{color:inherit;text-decoration:none}
.mnp .headline{font-size:62px;text-align:center;line-height:1.25;margin-top:8px;white-space:nowrap}
.mnp .deck{text-align:center;font:italic 22px 'PT Serif',serif}
.mnp .photo{border:6px double;margin:14px 16px 4px;padding:4px;height:490px}
.mnp .photo img{width:100%;height:100%;object-fit:contain;background:#17130f;filter:grayscale(1) sepia(.35) contrast(1.15) brightness(1.15)}
.mnp figcaption{text-align:center;font-style:italic}
.mnp .cols,.mnp .stats{display:grid;grid-template-columns:repeat(3,1fr)}
.mnp .cols{margin:20px 0 40px;font-size:14px}
.mnp .cols>div,.mnp .stats>div{padding:0 16px;border-left:1px solid #5a4e3c}
.mnp .cols>div:first-child{border:0}
.mnp h3{font-size:18px;margin-bottom:8px}
.mnp .cols p{margin-bottom:8px}
.mnp .drop:first-letter{float:left;font-size:40px;line-height:1;padding-right:4px}
.mnp .seal{float:right;width:72px;height:72px;border:3px double;border-radius:50%;display:grid;place-content:center;text-align:center;font-size:9px;transform:rotate(14deg)}
.mnp blockquote{border:3px double;padding:14px;font-style:italic;font-size:15px}
.mnp .row{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.mnp button,.mnp summary,.mnp .btn-link{background:none;color:inherit;border:1px solid;padding:3px 7px;font-size:11px;cursor:pointer;box-shadow:inset 0 0 0 2px #f4ecd8,inset 0 0 0 3px #6b5d48;display:inline-block}
.mnp button.dark{background:#2b241b;color:#f4ecd8}
.mnp button:disabled{opacity:.55;cursor:wait}
.mnp .stats{border:3px double;padding:14px 0;text-align:center}
.mnp .stats h3{margin:0}
.mnp dl{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;margin-top:12px;border-top:1px solid;padding-top:8px}
.mnp dl div{display:flex;justify-content:space-between;align-items:center;font-size:11px}
.mnp dd{font-size:15px;font-weight:700}
.mnp .bar{display:flex;justify-content:space-between;align-items:center;border-top:3px double;border-bottom:3px double;padding:8px 0;margin:28px 0 12px;font-size:16px}
.mnp .bar h2{font-size:26px}
.mnp .bar.mid{justify-content:center;gap:24px;margin-top:16px}
.mnp .bar.mid h2{font-size:19px}
.mnp .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.mnp .box{border:3px double #4a4032;padding:10px}
.mnp article{position:relative;min-width:0;font-size:11.5px}
.mnp h4{font-size:14px;overflow-wrap:anywhere}
.mnp .grid h4,.mnp .lineup-card h4,.mnp .wanted-card h4{margin-right:70px;min-height:40px}
.mnp .lineup-card,.mnp .wanted-card{position:relative}
.mnp .stamp{position:absolute;top:8px;right:4px;border:2px solid;border-radius:4px;padding:1px 4px;font-size:10px;font-style:normal;text-align:center;transform:rotate(12deg);opacity:.75;color:#6e2f25}
.mnp .clip{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;height:62px;margin:6px 0;overflow-wrap:anywhere}
.mnp details p{margin-top:6px;overflow-wrap:anywhere}
.mnp summary{display:inline-block;list-style:none}
.mnp .cards article{display:flex;flex-direction:column;padding:0 8px;border-right:1px solid #776a55}
.mnp .cards p{flex:1;margin-top:8px;overflow-wrap:anywhere}
.mnp .meta{display:flex;justify-content:space-between;border-block:1px solid;padding:4px 0;font-size:11px}
.mnp .crew{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.mnp .who{display:flex;gap:10px;min-height:105px}
.mnp .who img{width:88px;height:100px;object-fit:cover;border:1px solid;filter:grayscale(1) sepia(.4) contrast(1.15);mix-blend-mode:multiply}
.mnp .who h4{font-size:24px}
.mnp .who>div>span{display:inline-block;border:1px solid;padding:0 6px;margin:0 8px 6px 0;font:700 11px Oswald,sans-serif}
.mnp .crew footer{display:flex;justify-content:space-between;border-top:1px solid;padding-top:6px;font-size:10px}
.mnp .end{display:flex;justify-content:space-between;align-items:center;border-top:3px double;margin-top:20px;padding-top:12px}
.mnp .end b{border:3px double;padding:2px 10px}
.mnp :focus-visible{outline:2px solid #6e2f25}
.mnp{color:#24190f;background:#cdb185 var(--paper)}
.mnp .sheet{background:radial-gradient(ellipse farthest-side at center,transparent 80%,#8a5a2540),var(--paper);box-shadow:inset 0 0 70px #6b3f1699,inset 0 0 14px #4a290c80}
.mnp h2,.mnp h3,.mnp h4,.mnp nav,.mnp .dateline,.mnp dl,.mnp button,.mnp summary,.mnp .stamp,.mnp footer,.mnp .bar span,.mnp small,.mnp .sub,.mnp .who>div>span,.mnp .btn-link{font-family:'Roboto Condensed','Arial Narrow',sans-serif}
.mnp .mast{position:relative;width:912px;margin:0 auto}
.mnp .mast img{display:block;width:100%}
.mnp .mast .logo{position:absolute;width:52px;left:430px;top:36px}
.mnp .headline{font-size:64px;font-weight:700;letter-spacing:-.5px}
.mnp .photo,.mnp .box,.mnp .stats,.mnp .end b,.mnp blockquote{border:12px solid transparent;border-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='48' fill='none' stroke='%234a3520'%3E%3Cpath stroke-width='1.8' d='M10 1H38Q38 10 47 10V38Q38 38 38 47H10Q10 38 1 38V10Q10 10 10 1Z'/%3E%3Cpath d='M14 5H34Q34 14 43 14V34Q34 34 34 43H14Q14 34 5 34V14Q14 14 14 5Z'/%3E%3Cg%3E%3Ccircle cx='5' cy='5' r='2.5'/%3E%3Ccircle cx='43' cy='5' r='2.5'/%3E%3Ccircle cx='5' cy='43' r='2.5'/%3E%3Ccircle cx='43' cy='43' r='2.5'/%3E%3C/g%3E%3C/svg%3E") 16 stretch}
.mnp .box{padding:3px 5px}
.mnp .end b{border-width:9px;padding:0 6px}
.mnp .stats{padding:2px 0}
.mnp .stats>div+div{border:0;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='100' preserveAspectRatio='none' fill='none' stroke='%234a3520'%3E%3Cpath d='M6 0V38M6 62V100M6 38l4 7-4 7-4-7zM6 52l3 5-3 5-3-5z'/%3E%3Ccircle cx='6' cy='35' r='2'/%3E%3Ccircle cx='6' cy='65' r='2'/%3E%3C/svg%3E") left center/12px 100% no-repeat}
.mnp dt::after{content:":"}
.mnp dl div{border-bottom:1px solid #4a352066;padding-bottom:5px}
.mnp .bar{border:0;background:linear-gradient(#4a3520 0 0) top/100% 3px no-repeat,linear-gradient(#4a3520 0 0) 0 5px/100% 1px no-repeat,linear-gradient(#4a3520 0 0) 0 calc(100% - 5px)/100% 1px no-repeat,linear-gradient(#4a3520 0 0) bottom/100% 3px no-repeat;padding:13px 0}
.mnp .photo img{filter:grayscale(1) sepia(.65) contrast(1.1) brightness(1.15)}
.mnp .who img{filter:none;object-fit:contain}
.mnp button,.mnp summary,.mnp .btn-link{box-shadow:inset 0 0 0 2px #e7d3aa,inset 0 0 0 3px #6b5030}
.mnp .headline{font-size:40px;font-weight:700;letter-spacing:-.4px;text-align:center;line-height:1.15;white-space:normal}
.mnp .stamp{position:absolute;top:2px;right:0;width:76px;height:auto;border:0;padding:0;transform:none;opacity:.92;mix-blend-mode:multiply;pointer-events:none}
.mnp .seal{float:right;width:100px;height:auto;border:0;border-radius:0;transform:none;mix-blend-mode:multiply;margin:0 0 4px 6px}
.mnp .end{gap:12px}
.mnp .end>*{display:flex;align-items:center;justify-content:center;min-height:36px;line-height:1}
.mnp .colophon{display:flex;justify-content:center;align-items:center;gap:14px;margin-top:14px;padding-top:12px;border-top:3px double #4a3520}
.mnp .colophon img{width:52px;height:auto}
.mnp .colophon p{font-family:'Noto Serif Display','Playfair Display',serif;font-stretch:62.5%;font-weight:800;font-size:38px;line-height:1.1;text-transform:uppercase}
.mnp .sub,.mnp .end span{font-family:'Noto Serif Display','Playfair Display',serif;font-style:normal;font-stretch:62.5%;font-weight:800}
.mnp .sub{font-size:21px}
.mnp .end span{font-size:19px;text-transform:none}
.mnp .empty-note{grid-column:1 / -1;border:2px dashed #5a4e3c;padding:12px;text-align:center;font-style:italic}
.mnp .err-note{color:#7f1d1d;font-size:11px;font-weight:700;margin-top:4px}
.mnp .edition-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;font:700 11px 'Roboto Condensed',sans-serif;letter-spacing:.08em;text-transform:uppercase}
.mnp .summary5{border:2px solid #4a3520;background:rgba(255,250,238,.52);padding:10px 14px;margin:10px 0 14px}
.mnp .summary5-hdr{font:700 12px 'Roboto Condensed',sans-serif;letter-spacing:.08em;margin-bottom:6px;border-bottom:1px solid #4a352066;padding-bottom:3px;text-transform:uppercase}
.mnp .summary5-list{list-style:none;display:grid;grid-template-columns:1fr;gap:3px;font-size:12.5px}
.mnp .summary5-list b{font-family:'Roboto Condensed',sans-serif;letter-spacing:.03em}
.mnp .mnp-redact{display:inline-block;background:#1a140e;color:#1a140e;padding:0 5px;border-radius:2px;font-family:ui-monospace,monospace;font-size:10px;letter-spacing:.04em;cursor:help;user-select:none;vertical-align:baseline}
.mnp .mnp-redact:hover{color:#f5ebd4}
.mnp .briefs-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0}
.mnp .brief-card{border:2px solid #4a3520;background:rgba(255,248,232,.38);padding:9px 11px;font-size:12px}
.mnp .brief-card h4{font-size:13px;letter-spacing:.05em;border-bottom:1px solid #4a352066;padding-bottom:3px;margin-bottom:5px;text-transform:uppercase}
.mnp .stamp-pill{display:inline-block;border:2px solid;padding:1px 6px;font:700 10px 'Roboto Condensed',sans-serif;letter-spacing:.06em;text-transform:uppercase;transform:rotate(-4deg);margin:3px 0}
.mnp .stamp-pill.is-merged{color:#14532d;border-color:#15803d;background:rgba(220,252,231,.65)}
.mnp .stamp-pill.is-rejected{color:#7f1d1d;border-color:#b91c1c;background:rgba(254,226,226,.7)}
.mnp .stamp-pill.is-human{color:#9a3412;border-color:#c2410c;background:rgba(255,237,213,.75)}
.mnp .stamp-pill.is-reverted{color:#7f1d1d;border-color:#991b1b;background:rgba(254,202,202,.85);transform:rotate(-9deg)}
.mnp .visual-duo{display:grid;grid-template-columns:1.35fr 1fr;gap:14px;margin:16px 0}
.mnp .bouncer{border:3px double #4a3520;padding:12px;background:rgba(248,239,218,.48)}
.mnp .bouncer-head{display:flex;align-items:center;gap:10px;border-bottom:1px solid #4a352080;padding-bottom:8px;margin-bottom:8px}
.mnp .bouncer-head img{width:44px;height:44px;object-fit:contain;border:1px solid #4a3520;mix-blend-mode:multiply}
.mnp .bouncer-step{display:grid;grid-template-columns:118px 1fr 48px;align-items:center;gap:8px;margin:5px 0;font-size:11px}
.mnp .bouncer-track{height:12px;border:1px solid #4a3520;background:#e4d3b0;position:relative}
.mnp .bouncer-fill{height:100%;background:#3d2b18}
.mnp .receipt{background:#faf6ea;color:#1f1912;border:1px dashed #6b5d48;padding:12px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;box-shadow:0 4px 12px rgba(45,28,12,.14)}
.mnp .receipt-hdr{text-align:center;border-bottom:1px dashed #6b5d48;padding-bottom:6px;margin-bottom:6px}
.mnp .receipt-row{display:flex;justify-content:space-between;gap:8px;margin:3px 0}
.mnp .receipt-total{border-top:1px dashed #6b5d48;border-bottom:1px dashed #6b5d48;padding:5px 0;margin:6px 0;font-weight:700}
.mnp .receipt-foot{text-align:center;margin-top:6px;font-size:10px;letter-spacing:.08em}
.mnp .wanted-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:10px 0}
.mnp .wanted-card{border:4px double #4a3520;background:radial-gradient(circle at center,#f8eed8 55%,#e5d2ab);padding:9px;position:relative;display:flex;flex-direction:column;gap:5px}
.mnp .wanted-banner{text-align:center;font:900 16px 'Playfair Display',serif;letter-spacing:.12em;border-bottom:2px solid #4a3520;padding-bottom:2px}
.mnp .wanted-bounty{text-align:center;font:700 12px 'Roboto Condensed',sans-serif;color:#7f1d1d}
.mnp .lineup-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;padding:10px;border:3px double #4a3520;background:repeating-linear-gradient(to bottom,transparent 0 21px,#4a352033 21px 22px),#efe3c8}
.mnp .lineup-card{background:rgba(255,250,238,.84);border:1px solid #4a3520;padding:8px;display:flex;flex-direction:column;gap:5px}
.mnp .cctv-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:10px 0}
.mnp .cctv-card{border:3px solid #2b241b;background:#17130f;color:#e7dcc4;padding:8px;font-family:ui-monospace,monospace;font-size:11px}
.mnp .cctv-frame{position:relative;height:130px;overflow:hidden;border:1px solid #6b5d48;margin-bottom:6px}
.mnp .cctv-frame img{width:100%;height:100%;object-fit:cover;filter:grayscale(1) contrast(1.45) brightness(.7)}
.mnp .cctv-rec{position:absolute;top:6px;left:8px;background:rgba(127,29,29,.88);color:#fecaca;padding:1px 6px;font-size:10px;font-weight:700}
.mnp .cctv-scan{position:absolute;inset:0;background:repeating-linear-gradient(to bottom,transparent 0 2px,rgba(0,0,0,.22) 2px 3px);pointer-events:none}
.mnp.is-night-edition{background:#111827;color:#e5dec9}
.mnp.is-night-edition .sheet{background:radial-gradient(ellipse at center,#1b2436 55%,#111827);color:#e5dec9;box-shadow:inset 0 0 60px rgba(0,0,0,.7)}
.mnp.is-night-edition .summary5,.mnp.is-night-edition .brief-card,.mnp.is-night-edition .bouncer,.mnp.is-night-edition .wanted-card,.mnp.is-night-edition .lineup-strip,.mnp.is-night-edition .lineup-card{background:rgba(15,23,42,.82);border-color:#64748b;color:#e5dec9}
.mnp.is-night-edition .receipt{background:#1e293b;color:#e2e8f0;border-color:#64748b}
.mnp.is-night-edition .bouncer-fill{background:#38bdf8}
.mnp.is-night-edition .mast img,.mnp.is-night-edition .stamp,.mnp.is-night-edition .seal{filter:invert(.88) hue-rotate(180deg);mix-blend-mode:screen}
.mnp.is-night-edition .who img{mix-blend-mode:normal}
.mnp.is-night-edition .mnp-redact{background:#e2e8f0;color:#e2e8f0}
.mnp.is-night-edition .mnp-redact:hover{color:#0f172a}
.mnp.is-night-edition button.dark{background:#e2e8f0;color:#0f172a}
.mnp.is-night-edition button,.mnp.is-night-edition summary,.mnp.is-night-edition .btn-link{box-shadow:inset 0 0 0 2px #1e293b,inset 0 0 0 3px #94a3b8}`;

export const DELIVERY_STAGE_CSS = `
@import url('https://fonts.googleapis.com/css2?family=Silkscreen:wght@400;700&family=Chakra+Petch:wght@600;700&display=swap');
@keyframes vpCourierFloat {
  0%, 100% { transform: translate(-50%, 0px); }
  50% { transform: translate(-50%, -4px); }
}
@keyframes vpNewspaperUnfurl {
  0% { opacity: 0; transform: translateY(20px) scale(0.88); filter: brightness(0.9); }
  65% { opacity: 1; transform: translateY(-2px) scale(1.005); filter: brightness(1.02); }
  100% { opacity: 1; transform: translateY(0px) scale(1); filter: brightness(1); }
}
.vp-delivery-wrap {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100%;
  background: #050811;
}
.vp-delivery-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 8px 14px;
  background: #0a1020;
  border-bottom: 2px solid #223047;
}
.vp-delivery-topbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #cbd5e1;
}
.vp-delivery-badge-img {
  display: block;
  width: auto;
  height: 46px;
  image-rendering: auto;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7));
}
.vp-delivery-png-btn {
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  line-height: 0;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.65));
  transition: transform 120ms ease, filter 120ms ease;
}
.vp-delivery-png-btn:hover {
  transform: translateY(-1px);
  filter: drop-shadow(0 3px 8px rgba(56, 189, 248, 0.35));
}
.vp-delivery-png-btn img {
  display: block;
  width: auto;
  height: 32px;
  image-rendering: pixelated;
}
.vp-delivery-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 18px 14px 16px;
  background: #050811;
}
.vp-delivery-scene {
  position: relative;
  width: min(100%, 1120px);
  aspect-ratio: 1493 / 519;
  overflow: hidden;
  user-select: none;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.6);
}
.vp-delivery-scene-bg {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
  image-rendering: pixelated;
}
.vp-delivery-scene-top {
  position: absolute;
  top: 2.8%;
  left: 30.2%;
  right: 1.6%;
  height: 15.5%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.vp-delivery-scene-top .vp-delivery-png-btn img {
  height: clamp(24px, 3.2vw, 38px);
}
.vp-delivery-shift-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 2px 10px 2px 4px;
  border: 2px solid #38bdf8;
  background: rgba(7, 13, 28, 0.92);
  color: #e2e8f0;
  font-size: clamp(10px, 1.05vw, 13px);
  font-weight: 800;
  letter-spacing: 0.04em;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 2px 2px 0 #020617;
}
.vp-delivery-shift-pill img {
  display: block;
  height: clamp(16px, 2vw, 24px);
  width: auto;
  image-rendering: pixelated;
}
.vp-delivery-courier {
  position: absolute;
  bottom: 10.5%;
  height: 55%;
  aspect-ratio: 1 / 1;
  transform: translateX(-50%);
  transition: left 680ms cubic-bezier(0.22, 0.61, 0.36, 1);
  pointer-events: none;
}
.vp-delivery-paper-bundle {
  position: absolute;
  left: 50%;
  bottom: 69%;
  padding: 4px 10px;
  background: #f5ebd4;
  color: #2c1e11;
  border: 2px solid #5a4328;
  font-family: Georgia, serif;
  font-size: clamp(9px, 0.95vw, 12px);
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 3px 3px 0 rgba(0, 0, 0, 0.6);
  animation: vpCourierFloat 1.1s ease-in-out infinite;
  pointer-events: none;
}
.vp-delivery-scene-bottom {
  width: min(100%, 1120px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 12px;
  pointer-events: none;
}
.vp-delivery-status {
  font-family: 'Silkscreen', 'Chakra Petch', 'Oswald', ui-monospace, monospace;
  font-size: clamp(13px, 1.35vw, 18px);
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1.35;
  color: #fef08a;
  text-transform: uppercase;
  text-align: center;
  text-shadow:
    0 2px 0 #020617,
    2px 2px 0 #020617,
    0 0 14px rgba(250, 204, 21, 0.35);
}
.vp-newspaper-reveal {
  animation: vpNewspaperUnfurl 580ms cubic-bezier(0.16, 1, 0.3, 1) both;
  transform-origin: top center;
}
`;
