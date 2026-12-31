import { ScanHeart } from 'lucide-react';
import { resumeNeighborScan, startNeighborScan, stopNeighborScan, useNeighborScan } from '@/flows/neighborScan';
import { ScanControls } from '@/components/items/ScanControls';

/** 友邻手册里的「扫描喜好」 */
export function NeighborScanControls() {
  return (
    <ScanControls
      name="neighbor-scan"
      texts="neighborScan"
      icon={ScanHeart}
      progress={useNeighborScan()}
      onStart={startNeighborScan}
      onResume={resumeNeighborScan}
      onStop={stopNeighborScan}
    />
  );
}
