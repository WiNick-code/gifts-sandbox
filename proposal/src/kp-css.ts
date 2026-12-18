// Стили документов КП. Один CSS для предпросмотра, публичной страницы, печати (PDF) и статики.
//
// Документ живёт на своих переменных и не зависит от палитры сайта: лист, который уходит клиенту,
// должен выглядеть одинаково у всех. Акцент — один (цвет продавца), видимых применений на экран
// не больше двух: линия под шапкой и, на публичной странице, главная кнопка.

export const KP_CSS = `.kp{--kp-ink:#15171a;--kp-muted:#5c6470;--kp-line:#d9dde3;--kp-soft:#f4f6f9;--kp-paper:#fff;
--kp-font:"Red Hat Text",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--kp-display:"Red Hat Display",var(--kp-font);
color:var(--kp-ink);background:var(--kp-paper);font:16px/1.55 var(--kp-font);color-scheme:light;direction:ltr;
max-width:820px;margin:0 auto;padding:48px 56px;text-align:left;overflow-wrap:anywhere}
.kp,.kp *{box-sizing:border-box}
.kp a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.kp-head{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}
.kp-brand{font:600 18px/1.25 var(--kp-display);margin:0;letter-spacing:-.005em}
.kp-contacts{font-size:14px;line-height:1.5;color:var(--kp-muted);margin-top:6px;letter-spacing:.01em}
.kp-contacts p{margin:0}
/* селектор с .kp — выше, чем правила заголовков приложения-хозяина: документ везде выглядит одинаково */
.kp .kp-title{font:700 28px/1.15 var(--kp-display);margin:0 0 6px;text-align:right;letter-spacing:-.01em}
.kp-meta{margin:0;text-align:right;font-size:13px;color:var(--kp-muted);letter-spacing:.01em}
.kp-to{margin:10px 0 0;text-align:right;font-size:14px}
.kp-rule{border:0;height:3px;background:var(--kp-accent);margin:20px 0 24px}
.kp-intro{max-width:65ch;margin:0 0 28px}
.kp-intro p{margin:0 0 8px}
.kp-intro p:last-child{margin-bottom:0}
.kp h2,.kp h3{font:700 16px/1.3 var(--kp-display);margin:0 0 8px}
.kp h2{font-size:18px}
.kp ul,.kp ol{margin:0 0 8px;padding-left:22px}
.kp li{margin:0 0 4px}
.kp-a-center{text-align:center}.kp-a-right{text-align:right}
.kp-table{width:100%;border-collapse:collapse;font-size:14px;margin:0 0 4px}
.kp-table th{font:600 11px/1.3 var(--kp-display);letter-spacing:.08em;text-transform:uppercase;color:var(--kp-muted);text-align:left;padding:0 10px 8px 0;border-bottom:1px solid var(--kp-ink)}
.kp-table td{padding:12px 10px 12px 0;border-bottom:1px solid var(--kp-line);vertical-align:top}
.kp-table .kp-num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;padding-right:22px}
.kp-table .kp-num:last-child{padding-right:0}
.kp-table .kp-n{color:var(--kp-muted);width:28px;font-variant-numeric:tabular-nums}
.kp-table .kp-thumb{width:64px;padding-right:16px}
.kp-thumb img{display:block;width:64px;height:64px;object-fit:contain;border-radius:6px;background:var(--kp-soft)}
.kp-table .kp-name{font-weight:600;width:30%}
.kp-desc{display:block;font-weight:400;color:var(--kp-muted);font-size:14px;margin-top:2px}
.kp-desc p{margin:0 0 2px}
.kp-sub{display:block;color:var(--kp-muted);font-size:12px;margin-top:2px;letter-spacing:.01em}
.kp-sum{font-weight:600;white-space:nowrap}
.kp-totals{display:flex;justify-content:flex-end;margin:12px 0 28px}
.kp-totals dl{margin:0;min-width:300px;font-size:14px}
.kp-totals dl>div{display:flex;justify-content:space-between;gap:24px;padding:5px 0}
.kp-totals dt{color:var(--kp-muted)}
.kp-totals dd{margin:0;font-variant-numeric:tabular-nums;white-space:nowrap}
.kp-totals .kp-grand{border-top:1px solid var(--kp-ink);margin-top:6px;padding-top:10px;font:600 18px/1.3 var(--kp-display)}
.kp-totals .kp-grand dt{color:var(--kp-ink)}
.kp-terms{margin:0 0 20px}
.kp-terms p{margin:0 0 8px}
.kp-disclaimer{margin:0 0 24px;padding:12px 14px;border:1px solid var(--kp-line);background:var(--kp-soft);font-size:14px;line-height:1.5;color:var(--kp-muted);letter-spacing:.01em}
.kp-foot{display:flex;align-items:center;gap:16px;padding-top:8px}
.kp-foot img{display:block;height:40px;width:auto;max-width:200px;object-fit:contain}
.kp-brief .kp-title{font-size:22px}
.kp-brief{padding:40px 48px}
.kp-brief .kp-table td{padding:8px 10px 8px 0}
.kp-cards{list-style:none;margin:0;padding:0}
.kp-card{display:grid;grid-template-columns:220px 1fr;gap:24px;padding:20px 0;border-top:1px solid var(--kp-line)}
.kp-card:first-child{border-top:0;padding-top:4px}
.kp-photo{margin:0;background:var(--kp-soft);border-radius:8px;aspect-ratio:1;display:flex;align-items:center;justify-content:center;overflow:hidden}
.kp-photo img{display:block;width:100%;height:100%;object-fit:contain}
.kp-pos{font:600 11px/1.3 var(--kp-display);letter-spacing:.08em;color:var(--kp-muted);margin:0 0 2px}
.kp-card .kp-name{font:700 18px/1.25 var(--kp-display);letter-spacing:-.005em}
.kp-card .kp-desc{font-size:14px;margin:4px 0 8px}
.kp-meta-line{color:var(--kp-muted);font-size:13px;margin:0 0 10px}
.kp-price{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;margin:0;font-size:14px;color:var(--kp-muted)}
.kp-price .kp-sum{font:700 18px/1.3 var(--kp-display);color:var(--kp-ink);margin-left:auto;font-variant-numeric:tabular-nums}
.kp [data-kp-block]{position:relative}
.kp-edit [data-kp-block]{cursor:text;border-radius:3px;transition:box-shadow .12s}
.kp-edit [data-kp-block]:hover{box-shadow:0 0 0 2px var(--kp-accent)}
.kp-edit [data-kp-type="image"]{cursor:pointer}
.kp-edit [data-kp-overridden="1"]::after{content:"изменено";position:absolute;top:-14px;right:0;font:500 10px/1 var(--kp-font);letter-spacing:.06em;text-transform:uppercase;color:var(--kp-accent)}
@media (max-width:640px){
.kp,.kp-brief{padding:24px 16px}
.kp-head{grid-template-columns:1fr}
.kp-title,.kp-meta,.kp-to{text-align:left}
.kp-card{grid-template-columns:1fr}
.kp-table thead{display:none}
.kp-table,.kp-table tbody,.kp-table tr,.kp-table td{display:block}
.kp-table tr{padding:12px 0;border-bottom:1px solid var(--kp-line)}
.kp-table td{border:0;padding:2px 0}
.kp-table .kp-thumb{width:auto;padding:0 0 8px}
.kp-thumb img{width:88px;height:88px}
.kp-table .kp-num,.kp-table .kp-n{text-align:left;width:auto}
.kp-table td[data-label]::before{content:attr(data-label);display:block;font:600 10px/1.6 var(--kp-display);letter-spacing:.08em;text-transform:uppercase;color:var(--kp-muted)}
.kp-totals dl{min-width:0}
/* в одну колонку итоги стоят у левого края, как остальной текст, а не отступают вправо */
.kp-totals{justify-content:flex-start}
}
@media print{
.kp,.kp-brief{max-width:none;padding:0;font-size:12px}
/* на листе второстепенный текст остаётся 13 px при основном 12 px */
.kp-contacts,.kp-desc,.kp-disclaimer{font-size:13px}
.kp-item,.kp-card,.kp-totals,.kp-tail{break-inside:avoid}
.kp-table thead{display:table-header-group}
.kp-rule,.kp-disclaimer,.kp-photo,.kp-thumb img{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.kp a{text-decoration:none}
}
`;
