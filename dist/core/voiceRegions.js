"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.voiceRegionOptions = void 0;
exports.isVoiceRegion = isVoiceRegion;
exports.voiceRegionOptions = [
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
];
function isVoiceRegion(value) {
    return exports.voiceRegionOptions.some((region) => region.value === value);
}
