import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '@/components/motion';
import { campusEndOfDay, campusPickerDay } from '../lib/campusTime';
import { serverNow } from '../lib/serverClock';

const red = '#9B1C31';
const ink = '#2B2525';
const dayName = new Intl.DateTimeFormat('en-CA', { dateStyle: 'full' });
const monthName = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric' });

/** All calendar arithmetic uses civil days. Only a chosen date becomes a Vancouver instant. */
export default function RequestExpiry({ value, needsConfirmation, onSelect }: {
  value: string; needsConfirmation?: boolean; onSelect: (iso: string) => void;
}) {
  const today = campusPickerDay(serverNow());
  const selected = campusPickerDay(Date.parse(value));
  const [month, setMonth] = useState(() => {
    const start = selected < today ? today : selected;
    return new Date(start.getFullYear(), start.getMonth(), 1, 12);
  });
  const year = month.getFullYear();
  const index = month.getMonth();
  const days = new Date(year, index + 1, 0).getDate();
  const first = month.getDay();
  const previousDisabled = year === today.getFullYear() && index === today.getMonth();
  const arrow = (change: number, disabled: boolean) => (
    <Pressable accessibilityRole="button" accessibilityLabel={change < 0 ? 'Previous month' : 'Next month'}
      disabled={disabled} style={s.arrow} onPress={() => setMonth(new Date(year, index + change, 1, 12))}>
      <Ionicons name={change < 0 ? 'chevron-back' : 'chevron-forward'} color={disabled ? '#BEAEAA' : red} size={19} />
    </Pressable>
  );
  return (
    <View style={s.calendar}>
      <View style={s.header}>
        {arrow(-1, previousDisabled)}
        <Text accessibilityLiveRegion="polite" style={s.month}>{monthName.format(month)}</Text>
        {arrow(1, year >= 9999 && index === 11)}
      </View>
      <View style={s.grid}>
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(name => <Text key={name} style={s.weekday}>{name}</Text>)}
        {Array.from({ length: first + days }, (_, i) => {
          if (i < first) return <View key={i} style={s.cell} />;
          const day = new Date(year, index, i - first + 1, 12);
          const active = !needsConfirmation && day.getTime() === selected.getTime();
          const past = day < today;
          return (
            <Pressable key={i} accessibilityRole="button" accessibilityState={{ selected: active, disabled: past }}
              accessibilityLabel={dayName.format(day)} disabled={past} style={[s.cell, active && s.chosen]}
              onPress={() => onSelect(campusEndOfDay(day).toISOString())}>
              <Text style={{ color: active ? 'white' : past ? '#AB9B9B' : ink }}>{day.getDate()}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={s.note}>Expires at the end of the day in Vancouver</Text>
    </View>
  );
}

const s = StyleSheet.create({
  calendar: { borderBottomWidth: 1, borderColor: '#EBDEDB', paddingBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { width: 48, height: 48, justifyContent: 'center', alignItems: 'center' },
  month: { flexShrink: 1, color: ink, fontWeight: '700', fontSize: 16, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  weekday: { width: '14.28%', textAlign: 'center', fontWeight: '600', color: '#6E6161', paddingVertical: 6 },
  cell: { width: '14.28%', minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  chosen: { backgroundColor: red },
  note: { color: '#685A5A', textAlign: 'center', fontSize: 13, marginTop: 6 },
});
