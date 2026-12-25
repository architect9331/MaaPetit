import { ScanHeart } from 'lucide-react';
import { startNeighborScan, stopNeighborScan, useNeighborScan } from '@/services/neighborScanService';
import { ScanControls } from '../ui/ScanControls';

/** 友邻手册里的「扫描喜好」 */
export function NeighborScanControls() {
  return (
    <ScanControls
      name="neighbor-scan"
      texts="neighborScan"
      icon={ScanHeart}
      progress={useNeighborScan()}
      onStart={startNeighborScan}
      onStop={stopNeighborScan}
    />
  );
}
