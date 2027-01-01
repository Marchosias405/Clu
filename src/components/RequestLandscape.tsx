import { fromByteArray } from 'base64-js';
import { Image } from 'expo-image';
import { StyleSheet } from 'react-native';

// The landscape is decorative. Keep long place names in real, wrapping text.
const landscape =
  '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="118" viewBox="0 0 220 118">' +
  '<circle cx="167" cy="31" r="19" fill="#ffd7ab"/><path fill="white" d="M74 40q6-8 12-5q10-15 17 0q8 0 10 5M189 18q4-6 9-4q7-13 14 0q8 0 8 4"/>' +
  '<path fill="#efe1d6" d="M0 118 89 62 99 65 131 44 153 58 175 42 192 48 220 29V118"/>' +
  '<path fill="#fff" d="m119 52 12-8 15 10-13-4-5 3-2-4Z"/>' +
  '<path fill="#dfdfcf" d="M0 118Q54 72 112 78T220 55V118"/><path fill="#c9d7c7" d="M0 118Q42 116 93 99T220 75V118"/>' +
  '<path fill="#a1b7a6" d="m112 65-9 17h5l-10 17h28l-10-17h5Zm94-21-7 15h4l-8 16h23l-8-16h4Z"/>' +
  '<path fill="#b4c9b8" d="M45 118Q96 103 141 100T220 82V118"/></svg>';
const hills = { uri: 'data:image/svg+xml;base64,' + fromByteArray(Uint8Array.from(landscape, char => char.charCodeAt(0))) };

export default function RequestLandscape() {
  return <Image pointerEvents="none" source={hills} style={StyleSheet.absoluteFill} contentFit="fill" accessible={false} />;
}
