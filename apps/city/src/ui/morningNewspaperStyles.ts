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
.mnp .grid h4{margin-right:56px;min-height:40px}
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
.mnp .who span{display:inline-block;border:1px solid;padding:0 6px;margin:0 8px 6px 0;font:700 11px Oswald,sans-serif}
.mnp .crew footer{display:flex;justify-content:space-between;border-top:1px solid;padding-top:6px;font-size:10px}
.mnp .end{display:flex;justify-content:space-between;align-items:center;border-top:3px double;margin-top:20px;padding-top:12px}
.mnp .end b{border:3px double;padding:2px 10px}
.mnp :focus-visible{outline:2px solid #6e2f25}
.mnp{color:#24190f;background:#cdb185 var(--paper)}
.mnp .sheet{background:radial-gradient(ellipse farthest-side at center,transparent 80%,#8a5a2540),var(--paper);box-shadow:inset 0 0 70px #6b3f1699,inset 0 0 14px #4a290c80}
.mnp h2,.mnp h3,.mnp h4,.mnp nav,.mnp .dateline,.mnp dl,.mnp button,.mnp summary,.mnp .stamp,.mnp footer,.mnp .bar span,.mnp small,.mnp .sub,.mnp .who span,.mnp .btn-link{font-family:'Roboto Condensed','Arial Narrow',sans-serif}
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
.mnp .headline{font-size:60px}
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
.mnp .err-note{color:#7f1d1d;font-size:11px;font-weight:700;margin-top:4px}`;

export const DELIVERY_STAGE_CSS = `
@keyframes vpCourierFloat {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-4px); }
}
@keyframes vpBookAura {
  0%, 100% { box-shadow: 0 0 18px rgba(251, 191, 36, 0.35), inset 0 0 16px rgba(56, 189, 248, 0.25); transform: scale(0.96); }
  50% { box-shadow: 0 0 34px rgba(251, 191, 36, 0.72), inset 0 0 26px rgba(56, 189, 248, 0.45); transform: scale(1.04); }
}
@keyframes vpNewspaperUnfurl {
  0% { opacity: 0; transform: translateY(24px) scale(0.84) rotateX(18deg); filter: brightness(0.85); }
  60% { opacity: 1; transform: translateY(-4px) scale(1.01) rotateX(0deg); filter: brightness(1.03); }
  100% { opacity: 1; transform: translateY(0px) scale(1) rotateX(0deg); filter: brightness(1); }
}
.vp-delivery-wrap {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100%;
}
.vp-delivery-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  background: #091020;
  border-bottom: 2px solid #223047;
  font-size: 11px;
  color: #cbd5e1;
}
.vp-delivery-btn {
  border: 1px solid #38bdf8;
  background: #0f1b33;
  color: #e0f2fe;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 9px;
  cursor: pointer;
}
.vp-delivery-btn:hover {
  background: #172a4d;
}
.vp-delivery-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 360px;
  padding: 28px 16px;
  background: radial-gradient(circle at 50% 45%, #182542 0%, #091020 75%);
  border-bottom: 3px solid #223047;
  overflow: hidden;
}
.vp-delivery-track {
  position: relative;
  width: min(560px, 100%);
  height: 190px;
  border: 2px solid #334155;
  background: linear-gradient(180deg, #0d172b 0%, #101d35 72%, #1d283f 72%, #121a2d 100%);
  overflow: hidden;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
}
.vp-delivery-courier {
  position: absolute;
  bottom: 26px;
  width: 128px;
  height: 128px;
  transform: translateX(-50%);
  transition: left 900ms cubic-bezier(0.22, 0.61, 0.36, 1);
}
.vp-delivery-paper-bundle {
  position: absolute;
  right: 12px;
  bottom: 36px;
  padding: 5px 8px;
  background: #f5ebd4;
  color: #2c1e11;
  border: 2px solid #5a4328;
  font-family: Georgia, serif;
  font-size: 10px;
  font-weight: 700;
  box-shadow: 3px 3px 0 rgba(0, 0, 0, 0.55);
  animation: vpCourierFloat 1.1s ease-in-out infinite;
}
.vp-delivery-book-glow {
  position: absolute;
  left: 50%;
  bottom: 32px;
  width: 140px;
  height: 120px;
  transform: translateX(-50%);
  border-radius: 999px;
  pointer-events: none;
  animation: vpBookAura 0.9s ease-in-out infinite;
}
.vp-delivery-status {
  margin-top: 14px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #fde68a;
  text-transform: uppercase;
  text-align: center;
}
.vp-delivery-sub {
  margin-top: 4px;
  font-size: 11px;
  color: #94a3b8;
  text-align: center;
}
.vp-newspaper-reveal {
  animation: vpNewspaperUnfurl 620ms cubic-bezier(0.16, 1, 0.3, 1) both;
  transform-origin: top center;
}
`;
