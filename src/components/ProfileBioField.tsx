import React from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

const BIO_LIMIT = 150;

type Props = {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
};

export default function ProfileBioField({ value, onChange, disabled }: Props) {
  // Match PostgreSQL char_length. Native maxLength counts an emoji like 🦝 twice.
  const count = Array.from(value).length;
  return (
    <View style={styles.field}>
      <View style={styles.heading}>
        <Text style={styles.label}>About me (optional)</Text>
        <Text style={[styles.count, count === BIO_LIMIT && styles.full]}
          accessibilityLabel={`${count} of ${BIO_LIMIT} characters`}>
          {count}/{BIO_LIMIT}
        </Text>
      </View>
      <TextInput
        accessibilityLabel="About me (optional)"
        accessibilityHint={`Up to ${BIO_LIMIT} characters. Shown on your full profile.`}
        style={styles.input}
        value={value}
        onChangeText={text => onChange(Array.from(text.replace(/\r\n?/g, "\n")).slice(0, BIO_LIMIT).join(""))}
        multiline
        textAlignVertical="top"
        placeholder="What do you enjoy outside of class?"
        placeholderTextColor="#635C5C"
        editable={!disabled}
      />
      <Text style={styles.hint}>Shown on your full profile. Leave out contact details.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { marginTop: 19, gap: 8 },
  heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 4 },
  label: { fontSize: 14, fontWeight: "800", color: "#2B2525" },
  count: { fontSize: 13, color: "#635C5C", fontVariant: ["tabular-nums"] },
  full: { color: "#9B1C31", fontWeight: "700" },
  input: {
    height: 104, borderWidth: 1, borderRadius: 12, borderColor: "#E8DDDF",
    paddingHorizontal: 16, paddingVertical: 12, fontSize: 16, lineHeight: 22,
    color: "#2B2525", backgroundColor: "#FBF8F8",
  },
  hint: { fontSize: 12, lineHeight: 17, color: "#635C5C" },
});
