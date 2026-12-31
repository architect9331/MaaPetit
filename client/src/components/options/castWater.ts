/** Which water an option says how to cast in, by the name that the calibration is kept under; null for any other option */
export function castWater(optionKey: string): 'coastal' | 'pond' | null {
  if (optionKey === 'CoastalFishing_CastStrategy') return 'coastal';
  return optionKey === 'InlandLakeFishing_CastStrategy' ? 'pond' : null;
}
