import riderImage from './assets/rider-image.png';
import { BrandLogo } from './BrandLogo';

export function BrandMark() {
  return (
    <div className="brand-mark">
      <img className="brand-rider" src={riderImage} alt="" width={129} height={97} />
      <BrandLogo />
    </div>
  );
}
