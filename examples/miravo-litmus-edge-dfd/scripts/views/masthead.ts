import { color, type Page } from "./model.ts";

const headings: Record<Page, string> = {
  floor: "Factory floor",
  production: "Line losses",
  maintenance: "Condition",
  energy: "Energy & utilities",
  quality: "Part trace",
  incidents: "Incident evidence",
  executive: "Shift comparison",
  routes: "Edge delivery",
};

function skyline() {
  const tower = (height: number, roof: string) => {
    const windows =
      height > 20
        ? `<span style="width:60%;height:25%;border-top:1px dashed #78A8B2;border-bottom:1px dashed #528396"></span>`
        : "";
    return `<span style="width:2.8%;height:${height}px;background-color:#204859;border-top:2px solid ${roof}"><span style="display:flex;justify-content:center;align-items:center;width:69%;height:100%;background-color:#183948">${windows}</span></span>`;
  };
  const blocks = (heights: number[]) => heights.map((h) => tower(h, "#377086")).join("");
  const pair = tower(46, "#6EAABC") + tower(41, "#458098");
  return `<div style="display:flex;align-items:flex-end;justify-content:space-between;flex-grow:1;width:0;max-width:820px;border-bottom:2px solid #377086">
    ${blocks([5, 8, 13, 9, 21, 13, 27, 22, 14])}${tower(37, "#6EAABC")}${blocks([31, 12, 20, 7, 10])}
    ${pair}${tower(65, color.good)}${pair}${blocks([18, 9, 13, 29, 22, 11])}${tower(36, "#6EAABC")}${blocks([22, 18, 17, 8, 13, 7, 5])}
  </div>`;
}

export function masthead(page: Page) {
  return `<div style="display:flex;align-items:center;justify-content:space-between;background-color:#10232C;border-left:5px solid ${color.good};padding:6px 12px">
    <div style="width:332px;max-width:100%">
      <div style="font-size:11px;color:${color.good};letter-spacing:1px;font-weight:700">MIRAVO &nbsp; × &nbsp; LITMUS EDGE &nbsp; <span style="color:${color.plan}">SIMULATION · UTC</span></div>
      <div style="font-size:21px;font-weight:600;color:#F3FAFF">Detroit 01 <span style="color:${color.measure}"> / </span> ${headings[page]}</div>
      <div style="font-family:monospace;font-size:12px;color:${color.plan}">Run \${resolved_run:text}</div>
    </div>
    ${skyline()}
  </div>`;
}
