if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.documentElement.classList.add('motion');
}

function revealImages() {
  if (!document.documentElement.classList.contains('motion')) return;
  var nodes = document.querySelectorAll('[data-reveal]');
  if (!nodes.length) return;
  function show(node) { node.classList.add('is-shown'); }
  if (!('IntersectionObserver' in window)) {
    nodes.forEach(show);
    return;
  }
  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      show(entry.target);
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.18, rootMargin: '0px 0px -6% 0px' });
  nodes.forEach(function (node) { observer.observe(node); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', revealImages);
} else {
  revealImages();
}
