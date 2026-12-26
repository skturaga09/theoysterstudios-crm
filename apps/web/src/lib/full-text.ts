const TEXT_BOX = 'textarea, input:not([type=password], [type=checkbox], [type=radio], [type=file], [type=color], [type=range])';

/** Hovering over any text box whose text is cut off shows all of it. One listener, so new boxes get it too. */
document.addEventListener("pointerover", (e) => {
  const box = e.target instanceof Element ? e.target.closest<HTMLInputElement | HTMLTextAreaElement>(TEXT_BOX) : null;
  // Boxes with their own hint, or already inside a Tooltip (it marks them with data-state), are left alone.
  if (!box || box.dataset.state || (box.title && box.title !== box.dataset.fullText)) return;
  const cut = box.scrollWidth > box.clientWidth + 1 || (box instanceof HTMLTextAreaElement && box.scrollHeight > box.clientHeight + 1);
  if (cut && box.value) box.title = box.dataset.fullText = box.value;
  else if (box.dataset.fullText !== undefined) {
    box.removeAttribute("title");
    delete box.dataset.fullText;
  }
});
