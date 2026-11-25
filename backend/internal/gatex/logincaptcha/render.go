package logincaptcha

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	mrand "math/rand/v2"
)

const (
	imgWidth  = 260
	imgHeight = 64
	scale     = 4
	glyphW    = 5
	glyphH    = 7
	gap       = 4
	spaceAdv  = 14
)

// glyphs is a 5x7 bitmap font for the characters of the questions.
var glyphs = map[rune][glyphH]string{
	'0': {"01110", "10001", "10011", "10101", "11001", "10001", "01110"},
	'1': {"00100", "01100", "00100", "00100", "00100", "00100", "01110"},
	'2': {"01110", "10001", "00001", "00010", "00100", "01000", "11111"},
	'3': {"11110", "00001", "00001", "01110", "00001", "00001", "11110"},
	'4': {"00010", "00110", "01010", "10010", "11111", "00010", "00010"},
	'5': {"11111", "10000", "11110", "00001", "00001", "10001", "01110"},
	'6': {"00110", "01000", "10000", "11110", "10001", "10001", "01110"},
	'7': {"11111", "00001", "00010", "00100", "01000", "01000", "01000"},
	'8': {"01110", "10001", "10001", "01110", "10001", "10001", "01110"},
	'9': {"01110", "10001", "10001", "01111", "00001", "00010", "01100"},
	'+': {"00000", "00100", "00100", "11111", "00100", "00100", "00000"},
	'x': {"00000", "00000", "10001", "01010", "00100", "01010", "10001"},
	'=': {"00000", "00000", "11111", "00000", "11111", "00000", "00000"},
	'?': {"01110", "10001", "00001", "00010", "00100", "00000", "00100"},
}

// render draws text (digits, + x = ? and spaces) with a little vertical jitter,
// background grid and noise, and returns the PNG bytes. The noise is cosmetic,
// not security relevant, so it uses the non-cryptographic generator.
func render(text string) ([]byte, error) {
	img := image.NewRGBA(image.Rect(0, 0, imgWidth, imgHeight))
	fill(img, color.RGBA{R: 248, G: 250, B: 252, A: 255})
	for x := 0; x < imgWidth; x += 16 {
		line(img, x, 0, x, imgHeight-1, color.RGBA{R: 224, G: 229, B: 235, A: 255})
	}
	for y := 0; y < imgHeight; y += 16 {
		line(img, 0, y, imgWidth-1, y, color.RGBA{R: 224, G: 229, B: 235, A: 255})
	}
	for i := 0; i < 220; i++ {
		img.SetRGBA(mrand.IntN(imgWidth), mrand.IntN(imgHeight), color.RGBA{R: uint8(120 + mrand.IntN(100)), G: uint8(120 + mrand.IntN(100)), B: uint8(120 + mrand.IntN(100)), A: 255})
	}

	total := 0
	for _, r := range text {
		total += advance(r)
	}
	x := max(8, (imgWidth-total)/2)
	baseY := (imgHeight - glyphH*scale) / 2
	ink := color.RGBA{R: 17, G: 24, B: 39, A: 255}
	for _, r := range text {
		if g, ok := glyphs[r]; ok {
			drawGlyph(img, g, x, baseY+mrand.IntN(9)-4, ink)
		}
		x += advance(r)
	}
	for i := 0; i < 5; i++ {
		line(img, mrand.IntN(imgWidth), mrand.IntN(imgHeight), mrand.IntN(imgWidth), mrand.IntN(imgHeight),
			color.RGBA{R: uint8(90 + mrand.IntN(80)), G: uint8(90 + mrand.IntN(80)), B: uint8(90 + mrand.IntN(80)), A: 255})
	}

	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func advance(r rune) int {
	if r == ' ' {
		return spaceAdv
	}
	return glyphW*scale + gap
}

func drawGlyph(img *image.RGBA, g [glyphH]string, x0, y0 int, c color.RGBA) {
	for row, bits := range g {
		for col, b := range bits {
			if b != '1' {
				continue
			}
			for dy := 0; dy < scale; dy++ {
				for dx := 0; dx < scale; dx++ {
					px, py := x0+col*scale+dx, y0+row*scale+dy
					if image.Pt(px, py).In(img.Rect) {
						img.SetRGBA(px, py, c)
					}
				}
			}
		}
	}
}

func fill(img *image.RGBA, c color.RGBA) {
	for y := 0; y < imgHeight; y++ {
		for x := 0; x < imgWidth; x++ {
			img.SetRGBA(x, y, c)
		}
	}
}

// line draws a Bresenham line.
func line(img *image.RGBA, x1, y1, x2, y2 int, c color.RGBA) {
	dx, dy := abs(x2-x1), -abs(y2-y1)
	sx, sy := 1, 1
	if x1 > x2 {
		sx = -1
	}
	if y1 > y2 {
		sy = -1
	}
	err := dx + dy
	for {
		if image.Pt(x1, y1).In(img.Rect) {
			img.SetRGBA(x1, y1, c)
		}
		if x1 == x2 && y1 == y2 {
			return
		}
		e2 := 2 * err
		if e2 >= dy {
			err += dy
			x1 += sx
		}
		if e2 <= dx {
			err += dx
			y1 += sy
		}
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
