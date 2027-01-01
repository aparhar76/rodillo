/** Our own line symbols, in the manner of the system ones. SF Symbols can't be used outside Apple's APIs. */
const T: Record<string, string> = {
  behind: '<path d="M15 4l-8 8 8 8"/>',
  previousBlock: '<path d="M6.500 5.500v13" stroke-width="3"/><path d="M18.500 5.500v13L9.500 12z" fill="currentColor"/>',
  goesOn: '<path d="M9 5l7 7-7 7"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14" stroke-width="4"/>',
  cameraRig:
    '<path d="M3 8.5A2.5 2.5 0 015.500 6H7l1.500-2h7L17 6h1.500A2.500 2.500 0 0121 8.500v8a2.500 2.500 0 01-2.500 2.500h-13A2.500 2.500 0 013 16.500z"/><circle cx="12" cy="12.500" r="3.600"/>',
  sound:
    '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z" fill="currentColor"/><path d="M15.500 9a4.200 4.200 0 010 6M18 6.500a8 8 0 010 11"/>',
  muted: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z" fill="currentColor"/><path d="M16 9.500l5 5M21 9.500l-5 5"/>',
  drone:
    '<rect x="8.500" y="9.500" width="7" height="5" rx="1.500" fill="currentColor"/><path d="M8.500 10L5.500 7M15.500 10l3-3M8.500 14l-3 3M15.500 14l3 3M2.500 6h6M15.500 6h6M2.500 18h6M15.500 18h6"/>',
  scenery: '<path d="M3 18.500l6-9 4 5.500 2.500-3 5.500 6.500z"/><circle cx="17" cy="6.500" r="1.800"/>',
  data: '<path d="M5 19v-6M12 19V5M19 19v-9" stroke-width="3"/>',
  minusSign: '<path d="M5 12h14" stroke-width="2.600"/>',
  plusSign: '<path d="M5 12h14M12 5v14" stroke-width="2.600"/>',
  trainer: '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="2"/><path d="M12 3.500V10M12 14v6.500M3.500 12H10M14 12h6.500"/>',
  settings:
    '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.600" fill="currentColor"/><circle cx="9" cy="17" r="2.600" fill="currentColor"/>',
  routes: '<path d="M2.500 19.500L9 7l4 7 2.500-3.500 6 9z" fill="currentColor"/><circle cx="17" cy="6" r="1.600" fill="currentColor"/>',
  sessions: '<path d="M5.500 19.500v-7M12 19.500v-15M18.500 19.500v-10" stroke-width="4.600"/>',
  options: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.400"/>',
  wentUp: '<path d="M6 15l6-6 6 6" stroke-width="3"/>',
  lowPart: '<path d="M6 9l6 6 6-6" stroke-width="3"/>',
  same: '<path d="M6.500 9.500h11M6.500 14.500h11" stroke-width="3"/>',
  erase: '<path d="M5 7h14M10 7V4.500h4V7M7 7l1 12.500h8L17 7"/>',
  fetchIt: '<path d="M12 4v11M7.500 10.500L12 15l4.500-4.500M5 19.500h14"/>',
};
export const icon = (n: keyof typeof T | string): string =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${T[n] ?? ''}</svg>`;
