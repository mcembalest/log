// Static fallback before the app loads a scheme, including offline and nested dark surfaces.
import plugin from "tailwindcss/plugin"
import { DEFAULT_PROVIDER_COLORS, providerEntries } from "../src/lib/visual-tokens.ts"

export default plugin(({ addBase }) => addBase({
  ":where(:root)": Object.fromEntries(providerEntries(DEFAULT_PROVIDER_COLORS.light, "variable")),
  ":where(.dark)": Object.fromEntries(providerEntries(DEFAULT_PROVIDER_COLORS.dark, "variable")),
}))
