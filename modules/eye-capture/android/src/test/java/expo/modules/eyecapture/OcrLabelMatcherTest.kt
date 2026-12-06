package expo.modules.eyecapture

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OcrLabelMatcherTest {
  @Test
  fun timeframeMustMatchAtTokenBoundaries() {
    assertTrue(containsExactOcrLabel("1m", "1m"))
    assertTrue(containsExactOcrLabel("Chart · 1m · 00:30", "1m"))
    assertFalse(containsExactOcrLabel("11m", "1m"))
    assertFalse(containsExactOcrLabel("1mm", "1m"))
  }

  @Test
  fun assetMustNotMatchAsPartOfAnotherLabel() {
    assertTrue(containsExactOcrLabel("EUR/USD OTC", "EUR/USD"))
    assertFalse(containsExactOcrLabel("EUR/USDOTC", "EUR/USD"))
    assertFalse(containsExactOcrLabel("Pineapple", "Apple"))
    assertFalse(containsExactOcrLabel("AIM", "AI"))
  }

  @Test
  fun emptyExpectedLabelNeverMatches() {
    assertFalse(containsExactOcrLabel("1m", " "))
  }
}
