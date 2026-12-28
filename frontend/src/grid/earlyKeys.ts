/**
 * Letters typed on a cell before its editor has opened. The grid itself only
 * remembers the last one, so on a slow computer "Bay" would become "ay".
 * The editor picks these up when it opens.
 */
export const earlyKeys = { text: "" };
