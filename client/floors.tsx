import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { floorLine, type Floor, type HostInfo } from "./hosts-model";
import { STATE_ORDER, summary } from "./model";
import { Chip, Muted, StatusDot, font, pressStyle, space } from "./ui";

/** A floor's title: its host, what its agents are doing, and a chevron that folds it. */
export const FloorTitle = memo(function FloorTitle({
  theme,
  floor,
  folded,
  current,
  onToggle,
}: {
  theme: PluginTheme;
  floor: Floor;
  folded: boolean;
  /** The host the app has open. */
  current: boolean;
  onToggle: (hostId: string, live: boolean) => void;
}) {
  const { colors } = theme;
  // The most pressing state of the floor sets the dot; a floor nobody is in has none.
  const top = STATE_ORDER.find((state) => state !== "closed" && floor.counts[state] > 0) ?? null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={`${floor.label}, ${summary(floor.counts)}${folded ? ", folded" : ""}`}
      onPress={() => onToggle(floor.hostId, floor.live > 0)}
      style={pressStyle(({ hovered, pressed }) => ({
        minHeight: 40,
        marginTop: space.sm,
        paddingHorizontal: space.lg,
        flexDirection: "row",
        alignItems: "center",
        gap: space.sm,
        borderTopWidth: 1,
        borderColor: colors.border,
        backgroundColor: hovered || pressed ? colors.surface1 : "transparent",
      }))}
    >
      <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
      {top ? <StatusDot theme={theme} state={top} /> : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: font.base, fontWeight: "600" }}>
        {floor.label}
      </Text>
      {current ? (
        <Muted theme={theme} size={font.xs}>
          this host
        </Muted>
      ) : null}
      <View style={{ flex: 1 }} />
      <Muted theme={theme} size={font.xs} numberOfLines={1}>
        {floorLine(floor)}
      </Muted>
    </Pressable>
  );
});

/**
 * Under the last floor: hosts nobody is in, each opening its floor when
 * pressed, and hosts that are not connected.
 */
export function FoldedFloors({
  theme,
  quiet,
  away,
  nobody,
  onOpen,
}: {
  theme: PluginTheme;
  quiet: readonly Floor[];
  away: readonly HostInfo[];
  /** No floor has anybody in. */
  nobody: boolean;
  onOpen: (hostId: string, live: boolean) => void;
}) {
  if (!nobody && quiet.length === 0 && away.length === 0) return null;
  return (
    <View style={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm }}>
      {nobody ? (
        <Muted theme={theme} size={font.sm}>
          Nobody is in on any host
        </Muted>
      ) : null}
      {quiet.length > 0 ? (
        <View style={{ gap: space.xs }}>
          <Muted theme={theme} size={font.xs}>
            {quiet.length} {quiet.length === 1 ? "host" : "hosts"} with nobody in
          </Muted>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
            {quiet.map((floor) => (
              <Chip
                key={floor.hostId}
                theme={theme}
                label={floor.label}
                count={floor.counts.closed > 0 ? floor.counts.closed : undefined}
                selected={false}
                onPress={() => onOpen(floor.hostId, false)}
              />
            ))}
          </View>
        </View>
      ) : null}
      {away.length > 0 ? (
        <Muted theme={theme} size={font.xs}>
          Not connected: {away.map((host) => host.label).join(", ")}
        </Muted>
      ) : null}
    </View>
  );
}
