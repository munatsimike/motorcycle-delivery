(() => {
  const track = document.querySelector('#customer-walkthrough-track');
  const controls = document.querySelector('[data-walkthrough-controls]');
  const prev = controls?.querySelector('[data-walkthrough-prev]');
  const next = controls?.querySelector('[data-walkthrough-next]');
  if (!track || !controls || !prev || !next) return;
  const items = [...track.children];
  if (items.length < 2) return;
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const maxScroll = () => Math.max(0, track.scrollWidth - track.clientWidth);
  function update() {
    prev.disabled = track.scrollLeft <= 2;
    next.disabled = track.scrollLeft >= maxScroll() - 2;
  }
  function offset(item) {
    return item.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft;
  }
  function navigate(direction) {
    const current = track.scrollLeft;
    const target = direction > 0
      ? items.find(item => offset(item) > current + 4)
      : [...items].reverse().find(item => offset(item) < current - 4);
    const left = target ? Math.max(0, Math.min(maxScroll(), offset(target))) : direction > 0 ? maxScroll() : 0;
    track.scrollTo({ left, behavior: prefersReducedMotion.matches ? 'auto' : 'smooth' });
  }
  prev.addEventListener('click', () => navigate(-1));
  next.addEventListener('click', () => navigate(1));
  track.addEventListener('scroll', update, { passive: true });
  track.addEventListener('keydown', event => {
    if (event.target !== track) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      navigate(event.key === 'ArrowRight' ? 1 : -1);
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      track.scrollTo({ left: event.key === 'Home' ? 0 : maxScroll(), behavior: 'auto' });
    }
  });
  window.addEventListener('resize', update);
  controls.hidden = false;
  update();
})();
