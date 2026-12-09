// Motion's full feature set (animations, gestures, drag, layout), loaded
// asynchronously by <LazyMotion features={() => import(...)}> so it splits
// into its own chunk instead of shipping with first paint.
import { domMax } from "motion/react";

export default domMax;
