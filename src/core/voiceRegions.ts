import type { TranslationKey } from './i18n';

export const voiceRegionOptions = [
  { value: 'automatic', label: 'regionAutomatic' },
  { value: 'brazil', label: 'regionBrazil' },
  { value: 'hongkong', label: 'regionHongKong' },
  { value: 'india', label: 'regionIndia' },
  { value: 'japan', label: 'regionJapan' },
  { value: 'rotterdam', label: 'regionRotterdam' },
  { value: 'singapore', label: 'regionSingapore' },
  { value: 'southafrica', label: 'regionSouthAfrica' },
  { value: 'sydney', label: 'regionSydney' },
  { value: 'us-central', label: 'regionUSCentral' },
  { value: 'us-east', label: 'regionUSEast' },
  { value: 'us-south', label: 'regionUSSouth' },
  { value: 'us-west', label: 'regionUSWest' }
] as const satisfies ReadonlyArray<{
  value: string;
  label: TranslationKey;
}>;

export type VoiceRegion = (typeof voiceRegionOptions)[number]['value'];

export function isVoiceRegion(value: string): value is VoiceRegion {
  return voiceRegionOptions.some((region) => region.value === value);
}
