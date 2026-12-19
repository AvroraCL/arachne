// DOMRect and pointer positions are in viewport pixels. Fixed offsets and
// scrollHeight use local CSS pixels, which can differ under workspace zoom.
export const popupScale=el=>el.currentCSSZoom||parseFloat(getComputedStyle(document.documentElement).zoom)||1;
export function positionPopup(el,x,y){
  const factor=popupScale(el);
  el.style.left=x/factor+'px';
  el.style.top=y/factor+'px';
}

// Place small reversible edits near their trigger. Outside clicks dismiss
// without swallowing the next action or writing an unconfirmed value.
export function openInlineForm(panel,anchor,input){
  panel.popover='auto';panel.classList.add('inline-form');panel.setAttribute('role','dialog');
  panel.showPopover();
  const rect=anchor.getBoundingClientRect(),size=panel.getBoundingClientRect();
  const below=rect.bottom+5;
  const y=below+size.height<=innerHeight-6?below:rect.top-size.height-5;
  positionPopup(panel,Math.max(6,Math.min(rect.left,innerWidth-size.width-6)),Math.max(6,y));
  input.onkeydown=event=>{
    if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229){
      event.preventDefault();event.stopPropagation();panel.hidePopover();
      if(anchor.isConnected)anchor.focus({preventScroll:true});
    }
  };
  input.focus({preventScroll:true});input.select();
}
