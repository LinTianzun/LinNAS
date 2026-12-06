package main

import (
	"io"
	"regexp"
	"strings"
	"testing"
)

// readEmbeddedCSS reads a CSS file out of the embedded UI (server/ui/dist).
// The font-size token scale (UI-A1) lives in style.css / features.css, so the
// test guards the embedded copy — the same bytes that ship in the binary.
func readEmbeddedCSS(t *testing.T, name string) string {
	t.Helper()
	emb, err := embeddedUIFS()
	if err != nil {
		t.Fatalf("embeddedUIFS: %v", err)
	}
	f, err := emb.Open(name)
	if err != nil {
		t.Fatalf("打开内嵌 %s: %v", name, err)
	}
	defer f.Close()
	b, err := io.ReadAll(f)
	if err != nil {
		t.Fatalf("读取内嵌 %s: %v", name, err)
	}
	return string(b)
}

// TestFontSizeTokensDefined 验证 :root 上定义了完整的 8 档字号令牌(UI-A1)。
// 这是 Web 端「字号是唯一没 token 化的维度」的补齐:缺任一档都会让引用它的
// font-size:var(--fs-*) 回退到继承值,视觉会静默变化。
func TestFontSizeTokensDefined(t *testing.T) {
	css := readEmbeddedCSS(t, "style.css")
	for _, tok := range []string{
		"--fs-2xs", "--fs-xs", "--fs-sm", "--fs-md",
		"--fs-base", "--fs-lg", "--fs-xl", "--fs-display",
	} {
		// 令牌必须以 "--fs-x: <length>" 的形式定义(后面跟冒号和一个 px 值)。
		re := regexp.MustCompile(regexp.QuoteMeta(tok) + `\s*:\s*\d+px`)
		if !re.MatchString(css) {
			t.Errorf("style.css 缺少字号令牌定义 %s", tok)
		}
	}
}

// TestNoHalfPixelFontSize 验证内嵌 CSS 里不再有半像素 font-size(UI-A1 收敛目标)。
// 旧的 11.5/13.5/14.5px 等半像素值在非整数 DPR 下渲染模糊,已全部归并到最近的
// 整数令牌档位;这里防止新代码再引入。
func TestNoHalfPixelFontSize(t *testing.T) {
	halfPixel := regexp.MustCompile(`font-size\s*:\s*\d+\.5px`)
	for _, name := range []string{"style.css", "features.css"} {
		css := readEmbeddedCSS(t, name)
		if m := halfPixel.FindString(css); m != "" {
			t.Errorf("%s 仍存在半像素 font-size: %q", name, m)
		}
	}
}

// TestDesignColorTokensAligned 验证 :root 配色令牌已对齐 design-proposal/DESIGN_SPEC.md §3.1
// （默认主题 ink：深墨绿黑底 + 琥珀金强调），并定义了 spec 规范表面别名 --s1/--s2/--s3。
// 这是「设计系统落到双端」阶段 0（令牌层）的回归守卫：值漂移会让双端配色悄悄分叉，
// 缺 --s1/--s2/--s3 别名会让按 spec 写的新组件回退到继承/透明色。
func TestDesignColorTokensAligned(t *testing.T) {
	css := readEmbeddedCSS(t, "style.css")
	// 期望值精确对齐 spec §3.1。
	want := map[string]string{
		"--bg":         "#0a0c0b",
		"--bg-soft":    "#0e100f",
		"--panel":      "#101312",
		"--panel-2":    "#141816",
		"--line":       "#20261f",
		"--text":       "#e9ede9",
		"--accent":     "#e6a33e",
		"--accent-hi":  "#f3bd63",
		"--accent-ink": "#1b1406",
		"--ok":         "#5cc68a",
		"--err":        "#e36a57",
	}
	for tok, hex := range want {
		re := regexp.MustCompile(regexp.QuoteMeta(tok) + `\s*:\s*` + regexp.QuoteMeta(hex))
		if !re.MatchString(css) {
			t.Errorf("style.css 令牌 %s 应为 %s（对齐 DESIGN_SPEC §3.1），未找到", tok, hex)
		}
	}
	// spec 规范表面别名必须定义为 var(...) 引用（指向既有 --panel/--surface-3）。
	for _, alias := range []string{"--s1", "--s2", "--s3"} {
		re := regexp.MustCompile(regexp.QuoteMeta(alias) + `\s*:\s*var\(--`)
		if !re.MatchString(css) {
			t.Errorf("style.css 缺少 spec 表面别名 %s: var(--...) 定义", alias)
		}
	}
}

// TestFontSizeUsesTokens 验证 font-size 已经走令牌而非散落的裸 px(UI-A1 主目标)。
// style.css 的 body 字体简写与绝大多数 font-size 声明都应引用 var(--fs-*);
// 允许极少数第三方/组件库注入的例外,但令牌引用必须占绝对多数。
func TestFontSizeUsesTokens(t *testing.T) {
	css := readEmbeddedCSS(t, "style.css")
	tokenUses := strings.Count(css, "var(--fs-")
	if tokenUses == 0 {
		t.Fatalf("style.css 没有任何 var(--fs-*) 引用,字号令牌化未生效")
	}
	// 裸 px font-size(非 var)应当显著少于令牌引用。这里不要求为 0(存在
	// 个别第三方/特殊场景),但令牌必须占主导,否则视为退化回裸值写法。
	barePx := regexp.MustCompile(`font-size\s*:\s*\d+px`)
	bare := len(barePx.FindAllString(css, -1))
	if bare >= tokenUses {
		t.Errorf("style.css 裸 px font-size(%d) 不应多于令牌引用(%d)", bare, tokenUses)
	}
}
