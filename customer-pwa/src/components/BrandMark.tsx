import riderImage from '../assets/rider-cutout.webp';
import { BrandLogo } from './BrandLogo';

export function BrandMark() {
  return (
    <div className="brand-mark">
      <img src={riderImage} alt="" width={116} height={87} />
      <BrandLogo />
    </div>
  );
}
