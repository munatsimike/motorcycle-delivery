import brandR from './assets/riders-brand-r.webp';

export function BrandLogo() {
  return (
    <span className="brand-logo" role="img" aria-label="Riders Delivery">
      <img className="brand-letter" src={brandR} alt="" width={60} height={48} aria-hidden="true" />
      <span>
        <span className="name" aria-hidden="true">iders</span>
        <span className="caption" aria-hidden="true">DELIVERY</span>
      </span>
    </span>
  );
}
