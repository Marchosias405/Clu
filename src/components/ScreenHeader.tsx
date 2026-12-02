import React from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TabHeaderSlot, type MainTab } from './TabMasthead';

const PRIMARY = "#9B1C31";

type ScreenHeaderProps = {
  children: React.ReactNode;
  rowID?: string;
  tab?: MainTab;
};

/**
 * App header bar in the SFU primary color that extends behind the status bar
 * so it sits flush with the top of the screen. Header content (text/icons)
 * should be white to stay legible on the red background.
 */
export default function ScreenHeader({ children, rowID, tab }: ScreenHeaderProps) {
  const insets = useSafeAreaInsets();

  const header = (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <View nativeID={rowID} style={styles.row}>{children}</View>
    </View>
  );
  return tab ? <TabHeaderSlot tab={tab}>{header}</TabHeaderSlot> : header;
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: PRIMARY,
    paddingHorizontal: 20,
  },
  row: {
    minHeight: 54,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
