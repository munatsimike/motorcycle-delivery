const button = document.querySelector('.menu-button');
const nav = document.querySelector('#site-nav');

function setOpen(open) {
  nav?.classList.toggle('is-open', open);
  button?.setAttribute('aria-expanded', open ? 'true' : 'false');
}

button?.addEventListener('click', () => {
  setOpen(button.getAttribute('aria-expanded') !== 'true');
});

nav?.querySelectorAll('a').forEach((link) => {
  link.addEventListener('click', () => setOpen(false));
});

window.addEventListener('resize', () => {
  if (window.innerWidth > 768) {
    setOpen(false);
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && nav?.classList.contains('is-open')) {
    setOpen(false);
    button?.focus();
  }
});

function closeOutside(event) {
  if (!event.target.closest('.site-header')) setOpen(false);
}
document.addEventListener('focusin', closeOutside);
document.addEventListener('click', closeOutside);
