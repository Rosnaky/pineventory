import type { Theme } from "@glideapps/glide-data-grid";

const shared: Partial<Theme> = {
  fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
  baseFontStyle: "13px",
  headerFontStyle: "500 12px",
  editorFontSize: "13px",
  cellHorizontalPadding: 10,
};

// Keep these in step with the variables in styles.css.
export const lightTheme: Partial<Theme> = {
  ...shared,
  accentColor: "#2f7d5b",
  accentLight: "rgba(47, 125, 91, 0.1)",
  textDark: "#1c2321",
  textMedium: "#5f6b66",
  textLight: "#8b9691",
  textHeader: "#5f6b66",
  textHeaderSelected: "#ffffff",
  bgCell: "#ffffff",
  bgCellMedium: "#f6f8f7",
  bgHeader: "#f6f8f7",
  bgHeaderHovered: "#edf1ef",
  bgHeaderHasFocus: "#e4ebe7",
  borderColor: "#e3e8e5",
  horizontalBorderColor: "#e3e8e5",
  bgSearchResult: "#fdf3c7",
};

export const darkTheme: Partial<Theme> = {
  ...shared,
  accentColor: "#5bb98c",
  accentFg: "#10211a",
  accentLight: "rgba(91, 185, 140, 0.16)",
  textDark: "#e4e9e7",
  textMedium: "#9aa6a1",
  textLight: "#6d7974",
  textHeader: "#9aa6a1",
  textHeaderSelected: "#10211a",
  bgCell: "#161a19",
  bgCellMedium: "#1c2120",
  bgHeader: "#1c2120",
  bgHeaderHovered: "#242a28",
  bgHeaderHasFocus: "#2a322f",
  borderColor: "#2a312f",
  horizontalBorderColor: "#2a312f",
  bgSearchResult: "#4a4120",
};
