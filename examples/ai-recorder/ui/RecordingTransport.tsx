import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, type GestureResponderEvent, type PointerEvent } from 'react-native';
import Animated, {
  Easing, interpolate, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming,
} from 'react-native-reanimated';
import motionSpec from '../docs/recording-transport-motion/v1/motion.json';
import type { CapturePhase } from './navigation';
import { useTheme } from './theme';

const { geometry, appearance, easing, motion, reducedMotion } = motionSpec;
export const RECORD_CONTROL_SIZE = geometry.hitTarget.width;
const { face, record, stop } = geometry;
const PRESS_EASING = Easing.bezier(easing.press[0], easing.press[1], easing.press[2], easing.press[3]);
const SHAPE_EASING = Easing.bezier(easing.shape[0], easing.shape[1], easing.shape[2], easing.shape[3]);

const { x, y, blur, spread, opacityLight, opacityDark } = appearance.restShadow;
const REST_SHADOW = {
  light: `${x}px ${y}px ${blur}px ${spread}px rgba(0, 0, 0, ${opacityLight})`,
  dark: `${x}px ${y}px ${blur}px ${spread}px rgba(0, 0, 0, ${opacityDark})`,
};

const ACCESSIBLE_LABELS: Record<CapturePhase, string> = {
  idle: 'Start recording',
  starting: 'Starting…',
  recording: 'Stop and save recording',
  saving: 'Saving…',
  deleting: 'Deleting…',
  importing: 'Start recording',
};

type RecordingTransportProps = {
  phase: CapturePhase;
  onPress?: () => void;
  /** Force neutral disabled presentation when native capture is unavailable (e.g. web). */
  unavailable?: boolean;
  /** Optional high contrast transport for the Web video preview. */
  videoSurface?: 'workspace' | 'camera';
};

const IS_WEB = Platform.OS === 'web';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function browserMedia(query: string) {
  return IS_WEB && typeof window !== 'undefined' ? window.matchMedia?.(query) : undefined;
}

function useTransportReducedMotion() {
  const initialReducedMotion = useReducedMotion();
  const [reduceMotion, setReduceMotion] = useState(
    () => browserMedia(REDUCED_MOTION_QUERY)?.matches ?? initialReducedMotion,
  );

  useEffect(() => {
    if (IS_WEB) {
      const motionQuery = browserMedia(REDUCED_MOTION_QUERY);
      const updateMotion = () => setReduceMotion(motionQuery?.matches ?? false);
      motionQuery?.addEventListener('change', updateMotion);
      updateMotion();
      return () => {
        motionQuery?.removeEventListener('change', updateMotion);
      };
    }

    let readInitialPreference = true;
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      readInitialPreference = false;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (readInitialPreference) setReduceMotion(enabled);
    }, () => {});
    return () => {
      readInitialPreference = false;
      listener.remove();
    };
  }, []);

  return reduceMotion;
}

function isPointerInside(event: PointerEvent) {
  const { left, right, top, bottom } = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
  const { clientX, clientY } = event.nativeEvent;
  return clientX >= left && clientX < right && clientY >= top && clientY < bottom;
}

type NativePressAnchor = {
  identifier: number;
  originX: number;
  originY: number;
};

function findChangedNativeTouch(nativeEvent: GestureResponderEvent['nativeEvent'], identifier: number) {
  if (nativeEvent.changedTouches?.length) {
    return nativeEvent.changedTouches.find(touch => touch.identifier === identifier);
  }
  return nativeEvent.identifier === identifier ? nativeEvent : undefined;
}

export function RecordingTransport({
  phase,
  onPress,
  unavailable = false,
  videoSurface,
}: RecordingTransportProps) {
  const { mode, palette } = useTheme();
  const showStopGlyph = !unavailable && (phase === 'recording' || phase === 'saving');
  const disabled = unavailable || (phase !== 'idle' && phase !== 'recording');
  const busy = !unavailable && (phase === 'starting' || phase === 'saving' || phase === 'deleting');
  const label = unavailable ? ACCESSIBLE_LABELS.idle : ACCESSIBLE_LABELS[phase];
  const reduceMotion = useTransportReducedMotion();
  const [pressed, setPressed] = useState(false);
  const isPressed = !disabled && pressed;
  const overCamera = IS_WEB && videoSurface === 'camera';
  const faceFill = isPressed ? appearance.pressedFace[mode] : overCamera ? '#000' : palette.surfaceContainerHigh;
  const glyphFill = overCamera ? '#fff' : IS_WEB && videoSurface && showStopGlyph
    ? palette.onSurface : palette.onLiveContainer;
  const animate = !unavailable && !reduceMotion;

  const shape = useSharedValue<number>(showStopGlyph ? 1 : 0);
  const scale = useSharedValue<number>(reducedMotion.faceScale);
  const wasAnimating = useRef(animate);
  const activePointer = useRef<number | null>(null);
  const pointerReleasedInside = useRef(false);
  const nativePressAnchor = useRef<NativePressAnchor | null>(null);

  useLayoutEffect(() => {
    if (disabled) {
      activePointer.current = null;
      pointerReleasedInside.current = false;
      nativePressAnchor.current = null;
      setPressed(false);
    }
  }, [disabled]);

  useLayoutEffect(() => {
    const target = showStopGlyph ? 1 : 0;
    if (animate && wasAnimating.current) {
      shape.set(withTiming(target, {
        duration: showStopGlyph ? motion.recordToStop.durationMs : motion.stopToRecord.durationMs,
        easing: SHAPE_EASING,
        reduceMotion: ReduceMotion.Never,
      }));
    } else {
      // Resync to the current phase when motion becomes available again.
      shape.set(target);
    }
    wasAnimating.current = animate;
  }, [animate, shape, showStopGlyph]);

  useLayoutEffect(() => {
    const feedback = isPressed ? motion.pressDown : motion.releaseOrCancel;
    scale.set(animate ? withTiming(feedback.scaleTo, {
      duration: feedback.durationMs,
      easing: PRESS_EASING,
      reduceMotion: ReduceMotion.Never,
    }) : reducedMotion.faceScale);
  }, [animate, isPressed, scale]);

  const faceMotion = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }), [scale]);
  const glyphMotion = useAnimatedStyle(() => {
    const progress = shape.get();
    const width = interpolate(progress, [0, 1], [record.width, stop.width]);
    const height = interpolate(progress, [0, 1], [record.height, stop.height]);
    return {
      width,
      height,
      top: (face.height - height) / 2,
      left: (face.width - width) / 2,
      borderRadius: interpolate(progress, [0, 1], [record.radius, stop.radius]),
    };
  }, [shape]);

  function clearPress() {
    activePointer.current = null;
    setPressed(false);
  }

  function cancelPointer(event: PointerEvent) {
    if (event.nativeEvent.pointerId === activePointer.current) clearPress();
  }

  function canActivateNativePress({ nativeEvent }: GestureResponderEvent) {
    const anchor = nativePressAnchor.current;
    const release = anchor && findChangedNativeTouch(nativeEvent, anchor.identifier);
    if (anchor && release) {
      nativePressAnchor.current = null;
      // Android can report coordinates local to another view at release. Page coordinates stay in the root.
      const { pageX, pageY } = release;
      const x = pageX - anchor.originX;
      const y = pageY - anchor.originY;
      return Number.isFinite(pageX) && Number.isFinite(pageY)
        && x >= 0 && x < RECORD_CONTROL_SIZE && y >= 0 && y < geometry.hitTarget.height;
    }

    // Native accessibility clicks can activate Pressable without a touch payload.
    const { identifier, changedTouches, touches, pageX, pageY } = nativeEvent;
    if (identifier != null || changedTouches?.length || touches?.length || pageX != null || pageY != null) {
      return false;
    }
    nativePressAnchor.current = null;
    return true;
  }

  function handlePress(event: GestureResponderEvent) {
    // RN Web dispatches pointer clicks through Pressable even with pointer capture.
    // A keyboard or assistive click has no pointer click count.
    if (IS_WEB && (event.nativeEvent as unknown as MouseEvent).detail > 0) {
      if (!pointerReleasedInside.current) return;
      pointerReleasedInside.current = false;
    }
    clearPress();
    if (!IS_WEB && !canActivateNativePress(event)) return;
    onPress?.();
  }

  const webPointerHandlers = IS_WEB ? {
    onPointerDown: (event: PointerEvent) => {
      const { button, isPrimary, pointerId } = event.nativeEvent;
      if (disabled || !isPrimary || button !== 0 || activePointer.current !== null) return;
      activePointer.current = pointerId;
      pointerReleasedInside.current = false;
      (event.currentTarget as unknown as HTMLElement).setPointerCapture(pointerId);
      setPressed(true);
    },
    onPointerMove: (event: PointerEvent) => {
      if (event.nativeEvent.pointerId === activePointer.current) setPressed(isPointerInside(event));
    },
    onPointerUp: (event: PointerEvent) => {
      if (event.nativeEvent.pointerId !== activePointer.current) return;
      pointerReleasedInside.current = isPointerInside(event);
      clearPress();
    },
    onPointerCancel: cancelPointer,
    onLostPointerCapture: cancelPointer,
    onBlur: clearPress,
  } : undefined;

  function handleNativeTouchStart({ nativeEvent }: GestureResponderEvent) {
    if (disabled || nativeEvent.touches?.length !== 1) return;

    const { identifier, pageX, pageY, locationX, locationY } = nativeEvent.touches[0];
    nativePressAnchor.current = identifier != null
      && Number.isFinite(pageX) && Number.isFinite(pageY)
      && Number.isFinite(locationX) && Number.isFinite(locationY)
      ? { identifier, originX: pageX - locationX, originY: pageY - locationY }
      : null;
  }

  function handleNativeTouchEnd(event: GestureResponderEvent) {
    // Keep the anchor available for Pressability's onPress.
    if (event.nativeEvent.touches.length === 0) setPressed(false);
  }

  function handleNativeTouchCancel({ nativeEvent }: GestureResponderEvent) {
    const anchor = nativePressAnchor.current;
    if (anchor && !findChangedNativeTouch(nativeEvent, anchor.identifier)) return;
    nativePressAnchor.current = null;
    clearPress();
  }

  const nativeTouchHandlers = !IS_WEB ? {
    onTouchStart: handleNativeTouchStart,
    // Pressability may delay onPressOut on short taps. Restore the face on touch release.
    onTouchEnd: handleNativeTouchEnd,
    onTouchCancel: handleNativeTouchCancel,
  } : undefined;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      aria-busy={busy}
      disabled={disabled}
      onPress={disabled ? undefined : handlePress}
      onPressIn={(event) => {
        if (!disabled && (!IS_WEB || event.type === 'keydown')) setPressed(true);
      }}
      onPressOut={(event) => {
        if (!IS_WEB || event.type === 'keyup') setPressed(false);
      }}
      pressRetentionOffset={0}
      {...webPointerHandlers}
      {...nativeTouchHandlers}
      {...(IS_WEB ? { dataSet: { pressed: String(isPressed) } } : undefined)}
      testID="carbon-record-control"
      style={{
        width: RECORD_CONTROL_SIZE,
        height: geometry.hitTarget.height,
        flexShrink: 0,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Animated.View
        testID="carbon-record-control-face"
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={[{
          width: face.width,
          height: face.height,
          flexShrink: 0,
          borderRadius: face.radius,
          backgroundColor: faceFill,
          ...(overCamera ? { borderWidth: 3, borderColor: '#fff' } : {}),
          boxShadow: isPressed || disabled ? 'none' : REST_SHADOW[mode],
        }, faceMotion]}
      >
        <Animated.View
          testID="carbon-record-control-glyph"
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={[{
            position: 'absolute',
            backgroundColor: unavailable ? palette.outline : glyphFill,
            opacity: !unavailable && disabled ? appearance.pendingGlyphOpacity : 1,
          }, glyphMotion]}
        />
      </Animated.View>
    </Pressable>
  );
}
