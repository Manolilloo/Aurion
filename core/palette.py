"""Colores que de verdad ocupan una portada, para teñir con ellos la interfaz."""
import io
import math

from PIL import Image

SAMPLE_SIZE = (72, 102)
HUE_BINS = 24
MIN_CHROMA = 0.035        # por debajo es gris, negro o blanco
MIN_SPARK_DISTANCE = 50   # grados de tono entre los dos colores
MIN_SPARK_SHARE = 0.1     # peso mínimo del segundo color frente al primero


def _to_linear(channel):
    value = channel / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


_LINEAR = [_to_linear(channel) for channel in range(256)]


def _oklab(rgb):
    red, green, blue = (_LINEAR[channel] for channel in rgb)
    long = (0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue) ** (1 / 3)
    medium = (0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue) ** (1 / 3)
    short = (0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue) ** (1 / 3)
    return (
        0.2104542553 * long + 0.7936177850 * medium - 0.0040720468 * short,
        1.9779984951 * long - 2.4285922050 * medium + 0.4505937099 * short,
        0.0259040371 * long + 0.7827717662 * medium - 0.8086757660 * short,
    )


def _css(lab):
    lightness, a, b = lab
    hue = math.degrees(math.atan2(b, a)) % 360
    return f"oklch({lightness:.3f} {math.hypot(a, b):.3f} {hue:.1f})"


def _mean(samples):
    total = sum(weight for weight, _ in samples)
    return tuple(sum(weight * lab[axis] for weight, lab in samples) / total for axis in range(3))


def cover_palette(data):
    """Devuelve {'light', 'dark'}: los dos colores con más presencia, ordenados por su luz.

    Son el mismo cuando la portada solo tiene una familia de color.
    """
    image = Image.open(io.BytesIO(data)).convert("RGB").resize(SAMPLE_SIZE)
    bins = [[] for _ in range(HUE_BINS)]
    everything = []
    for count, rgb in image.getcolors(SAMPLE_SIZE[0] * SAMPLE_SIZE[1]):
        lab = _oklab(rgb)
        everything.append((count, lab))
        lightness, a, b = lab
        chroma = math.hypot(a, b)
        if chroma < MIN_CHROMA or not 0.15 < lightness < 0.97:
            continue
        hue = math.degrees(math.atan2(b, a)) % 360
        weight = count * chroma
        if 25 < hue < 85 and chroma < 0.1 and lightness > 0.55:
            weight *= 0.3  # la piel sale en casi todas las portadas y no las distingue
        bins[int(hue / 360 * HUE_BINS) % HUE_BINS].append((weight, lab))

    mass = [sum(weight for weight, _ in samples) for samples in bins]
    # Cada tono suma a sus vecinos para no partir un color entre dos casillas
    score = [mass[i] + 0.6 * (mass[i - 1] + mass[(i + 1) % HUE_BINS]) for i in range(HUE_BINS)]
    main = max(range(HUE_BINS), key=score.__getitem__)
    pixels = SAMPLE_SIZE[0] * SAMPLE_SIZE[1]
    if score[main] < pixels * 0.002:
        gray = _mean(everything)
        return {"light": _css(gray), "dark": _css(gray)}

    def color_at(index):
        return _mean(bins[index - 1] + bins[index] + bins[(index + 1) % HUE_BINS])

    def distance(index):
        gap = abs(index - main)
        return min(gap, HUE_BINS - gap) * 360 / HUE_BINS

    far = [i for i in range(HUE_BINS) if distance(i) >= MIN_SPARK_DISTANCE and mass[i] > 0]
    spark = max(far, key=score.__getitem__, default=main)
    if score[spark] < score[main] * MIN_SPARK_SHARE:
        spark = main
    dark, light = sorted((color_at(main), color_at(spark)))
    return {"light": _css(light), "dark": _css(dark)}
