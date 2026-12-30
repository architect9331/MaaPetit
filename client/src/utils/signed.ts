/** 带正负号的数，用在「收益 +120」这样的地方 */
export const signed = (value: number) => (value > 0 ? `+${value}` : String(value));
