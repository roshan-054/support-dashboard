import { LayoutDashboard } from 'lucide-react';
import { useBrand } from '../lib';

export default function BrandMark({ size = 32 }: { size?: number }) {
  const { brand } = useBrand();
  return brand.logo
    ? <img src={brand.logo} alt="" className="brandlogo" style={{ height: size, maxWidth: size * 3 }} />
    : <span className="brandicon" style={{ width: size, height: size }}><LayoutDashboard size={size * 0.55} /></span>;
}
