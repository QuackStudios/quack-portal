import { formatDate } from './domain.mjs';
import { escape, num, percent } from './ui.mjs';

function line(points) {
  return points.map(([x,y], i) => {
    if (!i) return 'M' + x + ' ' + y;
    const [previousX, previousY] = points[i-1], mid = (x+previousX)/2;
    return 'C' + mid + ' ' + previousY + ' ' + mid + ' ' + y + ' ' + x + ' ' + y;
  }).join(' ');
}
export function spark(values) {
  if (values.length < 2) return '';
  const max = Math.max(...values), min = Math.min(...values);
  const points = values.map((value,i) => [i * 79/(values.length-1)+1, 27-(value-min)*22/(max-min || 1)]);
  return '<svg class="sparkline" viewBox="0 0 82 30" aria-hidden="true"><path d="' + line(points) + '" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
}
function ceiling(number) {
  const step = Math.max(1, Math.ceil(number / 4));
  const magnitude = 10 ** Math.floor(Math.log10(step));
  const increment = magnitude >= 10 ? magnitude / 2 : magnitude;
  return Math.ceil(step / increment) * increment * 4;
}
export function chart(element, data, prior, label, rate = false) {
  if (!element || !data.length || data.every(point => point.value === null)) return () => {};
  const axis = value => rate ? percent(value) : num(value);
  let focus = -1;
  function paint() {
    const w = Math.max(250, element.clientWidth), h = 175, l = w < 400 ? 27 : 42, r = 3, t = 8, b = 137;
    const max = Math.max(...data.map(p=>p.value || 0), ...prior.map(p=>p.value || 0));
    const top = (rate ? ceiling(max * 100) / 100 : ceiling(max)) || 1;
    const x = i => l + (w-l-r) * i / Math.max(1,data.length-1);
    const y = value => b - (b-t)*(value || 0)/top;
    const points = data.map((point,i)=>[x(i),y(point.value)]);
    const guide = Array.from({length:5},(_,i) => {
      const value = top * i/4, row = y(value);
      return '<path class="chart-gridline" d="M'+l+' '+row+'H'+(w-r)+'"/><text x="'+(l-8)+'" y="'+(row+4)+'" text-anchor="end">'+axis(value)+'</text>';
    }).join('');
    const slots = Math.min(w < 440 ? 4 : 6,data.length);
    const labels = Array.from({length:slots},(_,i) => {
      const index = Math.round(i*(data.length-1)/Math.max(1,slots-1));
      return '<text x="'+x(index)+'" y="161" text-anchor="'+(i===0?'start':i===slots-1?'end':'middle')+'">'+formatDate(data[index].date)+'</text>';
    }).join('');
    const other = prior.length && prior.some(p=>p.value !== null) ? '<path d="'+line(prior.map((p,i)=>[x(i),y(p.value)]))+'" class="prior-line"/>' : '';
    const path = line(points);
    const endpoint=data.at(-1).value==null?'':'<circle cx="'+x(data.length-1)+'" cy="'+y(data.at(-1).value)+'" r="3.5" fill="var(--accent)"/>';
    element.innerHTML = '<svg class="trend-chart" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+escape(label)+' chart"><defs><linearGradient id="chart-fill" x1="0%" y1="0%" x2="0%" y2="100%" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".01"/></linearGradient></defs>'+guide+labels+'<path d="'+path+' L'+x(data.length-1)+' '+b+' L'+l+' '+b+'Z" fill="url(#chart-fill)"/>'+other+'<path d="'+path+'" class="current-line"/>'+endpoint+'<g class="chart-marker" visibility="hidden"><path/><circle r="5"/></g></svg><div class="chart-tooltip" hidden></div>';
    const tooltip = element.querySelector('.chart-tooltip'), marker = element.querySelector('.chart-marker');
    function show(index) {
      focus = index;
      const point = data[index], [px,py] = points[index];
      marker.setAttribute('visibility','visible');
      marker.querySelector('path').setAttribute('d','M'+px+' '+t+'V'+b);
      marker.querySelector('circle').setAttribute('cx',px);
      marker.querySelector('circle').setAttribute('cy',py);
      tooltip.innerHTML = '<span>'+formatDate(point.date)+(point.end !== point.date ? ' – '+formatDate(point.end) : '')+'</span><strong>'+(point.value === null ? 'Unavailable' : axis(point.value))+' '+escape(label.toLowerCase())+'</strong>'+(prior[index]?.value != null ? '<small>Previous period: '+axis(prior[index].value)+'</small>' : '');
      tooltip.hidden = false;
      tooltip.style.left = Math.max(0,Math.min(w-tooltip.offsetWidth,px+12))+'px';
      tooltip.style.top = Math.max(0,Math.min(b-tooltip.offsetHeight,py-50))+'px';
      element.setAttribute('aria-label', tooltip.textContent);
    }
    function clear() {
      marker.setAttribute('visibility','hidden');
      tooltip.hidden = true;
      element.setAttribute('aria-label',label + ' chart. Use left and right arrow keys to inspect values.');
    }
    element.onpointermove = event => {
      const localX = event.clientX - element.getBoundingClientRect().left;
      show(Math.max(0,Math.min(data.length-1,Math.round((localX-l)/(w-l-r)*(data.length-1)))));
    };
    element.onpointerleave = () => { if (document.activeElement !== element) clear(); };
    element.onfocus = () => show(Math.max(0,focus));
    element.onblur = clear;
    element.onkeydown = event => {
      if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return;
      event.preventDefault();
      show(event.key === 'Home' ? 0 : event.key === 'End' ? data.length-1 : Math.max(0,Math.min(data.length-1,focus+(event.key === 'ArrowRight' ? 1 : -1))));
    };
    if (document.activeElement === element) show(Math.max(0,focus));
  }
  const resize = new ResizeObserver(paint);
  resize.observe(element);
  paint();
  return () => resize.disconnect();
}
