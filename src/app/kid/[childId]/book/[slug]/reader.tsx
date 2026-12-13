[... earlier output omitted: 910 lines, 40648 characters dropped from the start ...]
          // Hide, don't remove: removing nodes shifts every position (CFI) after them, so the
          // reader could not tell how far a kid had read in that file and credit stalled.
          doc.querySelectorAll("#pg-header, #pg-footer, .pg-boilerplate, .pgheader").forEach((el) => {
            (el as HTMLElement).style.setProperty("display", "none", "important");
          });
          // Swipe inside the iframe (touches here do not reach the outer stage)
          let sx = 0, sy = 0;
          doc.addEventListener("touchstart", (ev: TouchEvent) => {
            const t = ev.changedTouches[0];
            if (!t) return;
            sx = t.clientX;
            sy = t.clientY;
          }, { passive: true });
          doc.addEventListener("touchend", (ev: TouchEvent) => {
            const t = ev.changedTouches[0];
            if (!t) return;
            const dx = t.clientX - sx;
            const dy = t.clientY - sy;
            if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
            turnRef.current(dx < 0 ? "next" : "prev");
          }, { passive: true });
          doc.addEventListener("keydown", (ev: KeyboardEvent) => {
            if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
            if (ev.key === "ArrowRight") {
              ev.preventDefault();
              turnRef.current("next");
            } else if (ev.key === "ArrowLeft") {
              ev.preventDefault();
              turnRef.current("prev");
            }
          });

          // Disable internal links so chapter jumps don't break the reader
          doc.querySelectorAll("a").forEach((a) => {
            a.removeAttribute("href");
            a.style.pointerEvents = "none";
            a.style.color = "inherit";
            a.style.textDecoration = "none";
          });

          // Drop short license markers and PG cross-edition notices.
          // Length guard prevents matching a large parent that merely contains a notice.
          doc.querySelectorAll("div, p, section, h4, table").forEach((el) => {
            const t = (el.textContent || "").trim();
            if (t.length > 600) return;
            if (
              /\*\*\*\s*(START|END)\s+OF\s+THE\s+PROJECT\s+GUTENBERG/i.test(t) ||
              /^The Project Gutenberg eBook of/i.test(t) ||
              /THE FULL PROJECT GUTENBERG.{0,10}LICENSE/i.test(t) ||
              /There are several editions of this ebook in the Project Gutenberg/i.test(t) ||
              /ILLUSTRATED EDITION OF THIS TITLE/i.test(t) ||
              /may be viewed at ebook/i.test(t) ||
              /Click on any of the filenumbers/i.test(t) ||
              /Cover of .*First Edition/i.test(t) ||
              /Title Page of .*First Edition/i.test(t)
            ) {
              (el as HTMLElement).style.setProperty("display", "none", "important");
            }
          });
          return new Promise<void>((resolve) => {
            const imgs = Array.from(doc.images);
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(finish, 3000);
            const waiting = imgs.filter((img) => !img.complete);
            if (waiting.length === 0) {
              finish();
              return;
            }
            let left = waiting.length;
            const one = () => {
              left -= 1;
              if (left <= 0) finish();
            };
            waiting.forEach((img) => {
              img.addEventListener("load", one, { once: true });
              img.addEventListener("error", one, { once: true });
            });
          });
        });

        try {
          await rendition.display(startCfiAtOpen ?? undefined);
        } catch {
          await rendition.display();
        }
        if (cancelled) return;
        setStatus("");
        // P157: the spot this visit opened at, before the kid could turn a page.
        visitOpenCfiRef.current = rendition.currentLocation()?.start?.cfi ?? startCfiAtOpen ?? null;

        rendition.on("relocated", (loc: { start?: { cfi?: string }; end?: { cfi?: string }; atEnd?: boolean; atStart?: boolean }) => {
          const cfi = loc?.start?.cfi;
          // A turn is finished once its location has been reported, even when the page did not
          // change (Previous on the first page), so the next queued turn can start at once.
          turnDoneRef.current?.();
          if (!cfi || !bookRef.current) return;
          // The page epub.js reported last time. Re-flows skipped below (Focus on/off) still move
          // the text without updating lastCfiRef, so a repeat is judged against this page instead.
          const prevShown = shownCfiRef.current;
          shownCfiRef.current = cfi;
          if (!primedRef.current) {
            // P157: keep the stops of user page turns made while locations load. Only runTurn sets
            // turningRef, so the opening display and re-flows are not recorded.
            if (turningRef.current) earlyTurnCfisRef.current.push(cfi);
            return;
          }
          if (cfi === prevShown) return;
          // Focus on/off re-flows the page. Those relocations are not reading.
          if (!turningRef.current && Date.now() < layoutUntilRef.current) return;
          // P252: the text moved more than 3 locations with no page turn and no re-flow of ours (something
          // scrolled epub.js's own container: an automation click on the book frame, find-in-page, focus moving into
          // the frame). That is not reading. Put the kid back on the screen they were on instead of showing and
          // saving the new spot (which also turned their furthest page into "re-reading" until they reopened).
          if (!turningRef.current && lastCfiRef.current && cfi !== lastCfiRef.current) {
            const jumped = bookRef.current.locations.locationFromCfi(cfi);
            if (Number.isFinite(jumped) && Math.abs(jumped - lastLocRef.current) > 3 && Date.now() - strayRestoreAtRef.current > 3000) {
              strayRestoreAtRef.current = Date.now();
              layoutUntilRef.current = Date.now() + 1500;
              shownCfiRef.current = lastCfiRef.current;
              void rendition.display(lastCfiRef.current);
              return;
            }
          }
          movedRef.current = true;
          if (turningRef.current) turnedSinceShownRef.current = true;
          // P242: a relocation this tab did not cause (a re-flow report, a link in the book) while another tab of
          // this browser has saved a different spot: this tab's report is old news. It keeps its own screen
          // but writes no saved spot, local or server. A page turn always saves its spot, as before.
          const holdSpot = !turningRef.current && otherTabMovedOn();
          const idx = bookRef.current.locations.locationFromCfi(cfi);
          const at = Number.isFinite(idx) ? Math.max(0, idx) : 0;
          const length = bookRef.current.locations.length() || 1;
          let pageNow: number;
          if (turningRef.current) {
            if (dirRef.current === 1) {
              turnsFwdRef.current += 1;
              locsFwdRef.current += Math.max(0, at - lastLocRef.current);
              if (locsFwdRef.current >= 2) splRef.current = turnsFwdRef.current / locsFwdRef.current;
            } else {
              turnsBackRef.current += 1;
              locsBackRef.current += Math.max(0, lastLocRef.current - at);
            }
            pageNow = pageRef.current + dirRef.current;
            // P168: display only. Paging back from a page number that was estimated too low (opened
            // on a new device, no saved page) used to stick at "Page 1" for many screens. Paging back
            // now never raises the number: when the screens still before this one (estimated from the
            // location) outnumber the pages left to count down, the number glides down in smaller
            // steps so it reaches 1 at the book's real first screen instead of too early.
            if (dirRef.current === -1 && !loc?.atStart) {
              const spl = locsBackRef.current >= 2 ? turnsBackRef.current / locsBackRef.current
                : locsFwdRef.current >= 2 || splLearnedRef.current ? splRef.current : displaySplRef.current;
              const left = Math.max(1, Math.round(at * spl));
              const cur = backPageRef.current ?? pageRef.current;
              const f = Math.max(cur - 1, 1 + ((cur - 1) * left) / (left + 1));
              backPageRef.current = f;
              pageNow = Math.min(pageRef.current, Math.max(2, Math.ceil(f - 1e-9)));
            }
            // P168: a finished goal's count stays until a turn at least 3 s later.
            if (goalDoneRef.current && Date.now() - goalDoneRef.current.at >= 3000) {
              goalDoneRef.current = null;
              setGoalDone(null);
            }
          } else {
            // Not a page turn (a re-flow or resize). Keep the number the reader saw and move it
            // only by how far the text moved, the same rule boot uses when it restores a position.
            pageNow = pageRef.current + Math.round((at - lastLocRef.current) * displaySplRef.current);
            // P165: pages per location changed, so the recorded first pages no longer line up.
            firstPageAtLocRef.current.clear();
          }
          // Until epub.js says this is the book's real last screen, keep the total at least one
          // above the page, so it never reads "13 of 13" and then grows to "14 of 14".
          let visualTotal = Math.max(totalRef.current, loc?.atEnd ? pageNow : pageNow + 1);
          // Let the total follow this session's measured screens per location when it is clearly
          // off, in damped steps so a noisy estimate cannot make it bounce, and snap it on the
          // book's real last screen (epub.js atEnd), so it can't stay inflated.
          if (turningRef.current && dirRef.current === 1) {
            if (loc?.atEnd) {
              visualTotal = pageNow;
            } else if (at < length - 1 && locsFwdRef.current >= 3) {
              const est = pageNow + Math.round((length - 1 - at) * splRef.current);
              if (Math.abs(est - totalRef.current) > Math.max(3, totalRef.current * 0.2)) {
                // A total far above the estimate (the unmeasured guess) drops to it at once; after
                // that each correction moves only halfway.
                const target = totalRef.current > est * 1.5 ? est : Math.round((totalRef.current + est) / 2);
                visualTotal = Math.max(pageNow + 1, target);
              }
            }
          }
          if (visualTotal !== totalRef.current) {
            totalRef.current = visualTotal;
            setTotal(visualTotal);
          }
          // Show the total once 3 locations have been measured, when a turn lands on the real last
          // screen, or (set in boot) when this book already has a learned screens-per-location.
          if (locsFwdRef.current >= 3 || (turningRef.current && dirRef.current === 1 && loc?.atEnd)) setTotalKnown(true);
          // P168: display only. The book's first screen is always Page 1.
          if (loc?.atStart) pageNow = 1;
          if (!(turningRef.current && dirRef.current === -1) || loc?.atStart) backPageRef.current = null;
          pageNow = Math.max(1, Math.min(visualTotal, pageNow));
          pageRef.current = pageNow;
          viewRef.current = pageNow;
          setPage(pageNow);
          // P165: display only (the far-ahead hint's page count).
          const firstSeenPage = firstPageAtLocRef.current.get(at);
          if (firstSeenPage === undefined || pageNow < firstSeenPage) firstPageAtLocRef.current.set(at, pageNow);
          lastCfiRef.current = cfi;
          anchorRef.current = cfi;
          const endCfi = loc?.end?.cfi;
          const { w: fw, h: fh } = fittedRef.current;
          const fs = prefs.current.size;
          anchorEndRef.current = endCfi ? { cfi, end: endCfi, w: fw, h: fh, fs } : null;
          lastLocRef.current = at;
          setAtLoc(at);
          if (!holdSpot) {
            try {
              localStorage.setItem(`ll-pos:${childId || "parent"}:${bookId}`, JSON.stringify({ cfi, loc: at, page: pageRef.current, total: totalRef.current, end: endCfi, w: fw, h: fh, fs }));
              seenPosRef.current = cfi;
            } catch { /* private mode */ }
          }
          turningRef.current = false;
          dirRef.current = 1;
          if (at > furthestRef.current) {
            // 60 s of reading time for each new location this turn reached (a refill, not a sum).
            allowanceMsRef.current = Math.max(allowanceMsRef.current, 60000 * (at - furthestRef.current));
            furthestRef.current = at;
            newPagesRef.current = furthestRef.current - sessionStartRef.current;
          }
          lastActivityRef.current = Date.now();
          if (childId && saveTimer.current) clearTimeout(saveTimer.current);
          if (childId) {
            saveTimer.current = setTimeout(() => {
              void saveProgress({
                childId,
                bookId,
                maxLocation: creditedMaxRef.current,
                totalLocations: bookRef.current?.locations.length() || 1,
                currentCfi: holdSpot ? undefined : cfi
              }).then((unlocked) => applyUnlocks(unlocked ?? []));
            }, 400);
            creditRef.current();
          }
        });

        try {
          await book.locations.generate(1600);
          if (cancelled) return;
          const length = book.locations.length() || 1;
          locTotalRef.current = length;
          setLocTotal(length);
          // P157: where this visit opened, before any turn. Turns made while locations loaded are
          // measured from here.
          const locOf = (c: string | null | undefined) => {
            if (!c) return NaN;
            const i = book.locations.locationFromCfi(c);
            return Number.isFinite(i) ? Math.max(0, i) : NaN;
          };
          const openShown = visitOpenCfiRef.current ?? startCfiAtOpen ?? null;
          const openShownIdx = locOf(openShown);
          const openIdx = Number.isFinite(openShownIdx) ? openShownIdx : startLocationAtOpen;
          const earlyTurns = earlyTurnCfisRef.current.length > 0;
          // P177 (display only): this device's saved spot wins only when it is at or ahead of the
          // spot saved on the server. A spot left here before the kid read further on another
          // device is older, so the book opens at the server's spot instead.
          const localSpot = (): string | null => {
            try {
              const savedPos = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
              const c = typeof savedPos?.cfi === "string" && savedPos.cfi ? savedPos.cfi : null;
              if (c && startCfiAtOpen && cfiBefore(c, startCfiAtOpen)) return null;
              return c;
            } catch {
              return null;
            }
          };
          // P157: if the kid turned pages while locations loaded, keep the spot they reached instead
          // of jumping back to the saved position from an earlier visit.
          if (!earlyTurns) {
            if (startCfiAtOpen) {
              try { await rendition.display(startCfiAtOpen); } catch { /* keep current spot */ }
            }
            const local = localSpot();
            if (local) {
              try { await rendition.display(local); } catch { /* fall back to current spot */ }
            }
          }
          // P168: the spot this visit meant to open at. When epub.js lands one screen early (a screen that
          // starts mid-paragraph), the kid saw an already-read screen and had to tap Next once. That tap
          // is now made for them right after loading (see below), through the normal turn path, so
          // credit, saves and the far-ahead window are exactly what the kid's own tap produced.
          let restoreTarget: string | null = null;
          if (!earlyTurns) {
            restoreTarget = localSpot() ?? startCfiAtOpen ?? null;
          }
          anchorEndRef.current = null;
          try {
            const sp = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
            if (restoreTarget && sp?.cfi === restoreTarget && typeof sp.end === "string" && Number.isFinite(sp.w) && Number.isFinite(sp.h)) {
              anchorEndRef.current = { cfi: restoreTarget, end: sp.end, w: sp.w, h: sp.h, fs: Number.isFinite(sp.fs) ? sp.fs : undefined };
            }
          } catch { /* private mode */ }
          const landedEarly = !!restoreTarget
            && (landedBefore(rendition, restoreTarget) || shortOfSavedScreen(rendition, restoreTarget));
          const shown = rendition.currentLocation()?.start?.cfi
            ?? startCfiAtOpen
            ?? null;
          const fromCfi = shown ? book.locations.locationFromCfi(shown) : startLocationAtOpen;
          const resumeIdx = Number.isFinite(fromCfi) ? Math.max(0, fromCfi) : startLocationAtOpen;
          // P157: turns made while locations loaded happened during this visit, so the far-ahead
          // window is still measured from where the visit opened, not from where those turns landed.
          sessionStartRef.current = earlyTurns ? Math.min(openIdx, resumeIdx) : resumeIdx;
          furthestRef.current = Math.max(startLocationAtOpen, resumeIdx);
          if (earlyTurns) {
            // P157: the furthest spot reached by turns during loading, this visit only.
            let earlyFurthest = openIdx;
            for (const c of earlyTurnCfisRef.current) {
              const i = locOf(c);
              if (Number.isFinite(i) && i > earlyFurthest) earlyFurthest = i;
            }
            if (resumeIdx > earlyFurthest) earlyFurthest = resumeIdx;
            if (earlyFurthest > furthestRef.current) furthestRef.current = earlyFurthest;
            if (earlyFurthest > openIdx) {
              // 60 s of reading time per new location, the same refill a turn after loading gives.
              allowanceMsRef.current = Math.max(allowanceMsRef.current, 60000 * (earlyFurthest - openIdx));
            }
            movedRef.current = true;
            turnedSinceShownRef.current = true;
          }
          creditedMaxRef.current = startLocationAtOpen;
          newPagesRef.current = 0;
          aheadVisitRef.current = false;
          lastCfiRef.current = shown;
          // P168: re-fits after opening (the box shrinks once "Loading pages…" becomes the page line)
          // must land on the spot the kid left, not on the start of the screen drawn at the old size.
          anchorRef.current = restoreTarget ?? shown;
          lastLocRef.current = resumeIdx;
          setAtLoc(resumeIdx);
          let seed = Math.max(1, Math.round(resumeIdx * displaySplRef.current));
          let restored = false;
          try {
            const saved = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
            if (saved && Number.isFinite(saved.page) && Number.isFinite(saved.total)) {
              const storedLoc = Number.isFinite(saved.loc)
                ? saved.loc
                : (saved.cfi ? book.locations.locationFromCfi(saved.cfi) : NaN);
              // P168: same spot as last time: show the page number the kid left on, never rescaled.
              let sameSpot = false;
              if (Number.isFinite(storedLoc) && Math.abs(resumeIdx - storedLoc) <= 1) {
                seed = Math.max(1, saved.page);
                sameSpot = true;
              } else if (Number.isFinite(storedLoc)) {
                seed = Math.max(1, Math.round(saved.page + (resumeIdx - storedLoc) * displaySplRef.current));
              } else {
                seed = Math.max(1, saved.page);
              }
              const est = Math.max(1, Math.round(length * displaySplRef.current));
              const learned = localStorage.getItem(`ll-spl:${childId || "parent"}:${bookId}`) !== null;
              if (!sameSpot && learned && saved.total > 0 && (saved.total > est * 1.25 || saved.total < est * 0.8)) {
                // The saved numbers came from an estimate that was clearly off. Rescale them once.
                seed = Math.max(1, Math.round(seed * est / saved.total));
                totalRef.current = Math.max(est, seed);
              } else {
                totalRef.current = Math.max(saved.total, seed);
              }
              setTotal(totalRef.current);
              restored = true;
            }
          } catch { /* private mode */ }
          if (!restored) {
            totalRef.current = Math.max(1, Math.round(length * displaySplRef.current));
            setTotal(totalRef.current);
          }
          // P168: landed one screen early: number this screen one lower; the automatic Next below
          // brings the kid to the screen (and page number) they left on.
          const earlyFix = landedEarly && seed > 1;
          if (earlyFix) seed -= 1;
          pageRef.current = seed;
          viewRef.current = seed;
          // P182: display only. The automatic Next below lands on the page the kid left on (seed + 1),
          // so show that number straight away instead of flashing the one-lower number first. The
          // counters (pageRef, viewRef) keep the lower value, so that Next moves them exactly as before.
          // If that Next brings no new screen, the shown number goes back to the counter shortly after.
          setPage(earlyFix ? seed + 1 : seed);
          if (earlyFix) window.setTimeout(() => setPage(pageRef.current), 3000);
          primedRef.current = true;
          seenPosRef.current = readPosCfi();
          setPagesReady(true);
          if (landedEarly) turnRef.current("next");
          let unlocked: { id: string; face_value: string }[] = [];
          if (childId) {
            unlocked = await saveProgress({
              childId,
              bookId,
              maxLocation: creditedMaxRef.current,
              totalLocations: length
            }) ?? [];
          }
          applyUnlocks(unlocked);
        } catch {
          // Book is open; page counts can fail on some catalog EPUBs.
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not open the book";
        setLoadError(msg);
        setStatus("");
      }
    }

    void boot();
    return () => {
      cancelled = true;
      creditRef.current();
    };
  }, [bookId, childId, epubPath]);

  useEffect(() => {
    const LOCATION_MS = 20000;
    const ACTIVITY_MS = 90000;
    // Reading time only earns credit while the kid is within this many locations of the credited
    // spot. Skimming far ahead and waiting there earns nothing.
    const CREDIT_WINDOW = 10;

    function markActivity() {
      lastActivityRef.current = Date.now();
    }

    function accumulate() {
      const now = Date.now();
      const active = now - lastActivityRef.current <= ACTIVITY_MS;
      const focused = document.visibilityState === "visible" && (document.hasFocus() || document.activeElement?.tagName === "IFRAME") && active;
      if (focused && visibleFromRef.current) {
        const delta = Math.min(60000, now - visibleFromRef.current);
        const counted = Math.min(delta, allowanceMsRef.current);
        allowanceMsRef.current -= counted;
        readMsRef.current += counted;
        sessionMsRef.current += delta;
      }
      visibleFromRef.current = focused ? now : 0;
      readMsRef.current = Math.min(readMsRef.current, LOCATION_MS * 2);
    }

    function payload() {
      return {
        childId,
        bookId,
        maxLocation: creditedMaxRef.current,
        totalLocations: bookRef.current?.locations.length() || 1,
        currentCfi: movedRef.current && turnedSinceShownRef.current && !otherTabMovedOn() ? lastCfiRef.current ?? undefined : undefined
      };
    }

    function credit() {
      accumulate();
      // Credit follows where the kid is actually reading: never past the location on screen, and
      // only while that is close to the credited spot. Time spent far ahead is not banked.
      const viewLoc = lastLocRef.current;
      // The window is measured from the credited spot, or from where this visit opened when that is
      // further on. A book reopened ahead of its credit (the saved position is saved on every turn,
      // the credit lags behind it) would otherwise count as far ahead before the first page turn,
      // and could never earn again. Skimming ahead during a visit is still far ahead.
      const windowFrom = Math.max(creditedMaxRef.current, sessionStartRef.current);
      const farAhead = viewLoc - windowFrom > CREDIT_WINDOW;
      if (farAhead) readMsRef.current = 0;
      const affordable = Math.floor(readMsRef.current / LOCATION_MS);
      const gap = farAhead ? 0 : Math.min(furthestRef.current, viewLoc) - creditedMaxRef.current;
      const sessionAffordable = sessionMsRef.current / LOCATION_MS;
      if (newPagesRef.current <= sessionAffordable) {
        setHint(false);
      } else if (newPagesRef.current >= 5 && newPagesRef.current > sessionAffordable + 2 && !hintShownRef.current) {
        hintShownRef.current = true;
        setHint(true);
      }
      // P96: hints only read the values above. They change no credit input and make no request.
      const stalled = !farAhead && rereadStalled({ viewLoc, furthest: furthestRef.current, allowanceMs: allowanceMsRef.current, affordable });
      if (!stalled) stallSinceRef.current = 0;
      else if (!stallSinceRef.current) stallSinceRef.current = Date.now();
      // P165: the far-ahead hints say how many pages to go back, and "far enough" once in range.
      // Read-only, like the line above: nothing here is a credit input.
      const measured = locsFwdRef.current >= 2 || splLearnedRef.current;
      if (farAhead) aheadVisitRef.current = true;
      const ahead = aheadHint({
        farAhead,
        stalled,
        wasAhead: aheadVisitRef.current,
        viewLoc,
        credited: creditedMaxRef.current,
        windowFrom,
        furthest: furthestRef.current,
        window: CREDIT_WINDOW,
        page: pageRef.current,
        firstPageOutside: firstPageAtLocRef.current.get(creditedMaxRef.current + CREDIT_WINDOW + 1) ?? null,
        spl: measured ? splRef.current : null
      });
      setHintBack(ahead.pagesBack);
      setHintKind(ahead.kind || (stalled && Date.now() - stallSinceRef.current >= REREAD_AFTER_MS ? "reread" : ""));
      if (gap > 0 && affordable > 0) {
        const advance = Math.min(gap, affordable);
        // P166: display only. Earning again within range of the counted spot: drop "far enough".
        if (ahead.kind === "back") aheadVisitRef.current = false;
        creditedMaxRef.current += advance;
        readMsRef.current -= advance * LOCATION_MS;
        readMsRef.current = Math.min(readMsRef.current, LOCATION_MS * 2);
        maxRef.current = creditedMaxRef.current;
        setHighest(creditedMaxRef.current);
        if (childId) {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            void saveProgress(payload()).then((unlocked) => applyUnlocks(unlocked ?? []));
          }, 1000);
        }
      }
    }

    function flush() {
      credit();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (!childId) return;
      const body = JSON.stringify(payload());
      navigator.sendBeacon("/api/progress", new Blob([body], { type: "application/json" }));
      // P241: this tab's spot has now been sent; it is not sent again until the tab turns another page.
      turnedSinceShownRef.current = false;
    }

    creditRef.current = credit;
    visibleFromRef.current = document.visibilityState === "visible" && (document.hasFocus() || document.activeElement?.tagName === "IFRAME") ? Date.now() : 0;

    function onVisibility() {
      if (document.visibilityState === "hidden") { storeLiveEnd(); flush(); }
      else {
        visibleFromRef.current = Date.now();
        turnedSinceShownRef.current = false;
      }
    }
    function persistSpl() {
      storeSpl();
    }
    function onPageHide() {
      persistSpl();
      flush();
    }

    budgetTimer.current = setInterval(credit, 2000);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("pointerdown", markActivity);
    document.addEventListener("keydown", markActivity);
    document.addEventListener("scroll", markActivity, true);
    const onResize = () => {
      turnsFwdRef.current = 0;
      locsFwdRef.current = 0;
      turnsBackRef.current = 0;
      locsBackRef.current = 0;
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      if (budgetTimer.current) clearInterval(budgetTimer.current);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("pointerdown", markActivity);
      document.removeEventListener("keydown", markActivity);
      document.removeEventListener("scroll", markActivity, true);
      // Unmount: credit and save immediately, not on the debounce timer.
      storeSpl();
      credit();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // P183: after the Kid Home link (leave below) has saved, this unmount runs once Kid Home is
      // already the page, so a save sent from here goes to Kid Home's address, where the server does
      // not run it and answers with a non-action reply ("An unexpected response was received from the
      // server" in the console). That save never reached the database, so skipping it changes nothing.
      if (childId && !leftRef.current) void saveProgress(payload());
    };
  }, [bookId, childId]);

  useEffect(() => {
    async function leave(href: string) {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      storeSpl();
      try {
        if (childId) {
          await saveProgress({
            childId,
            bookId,
            maxLocation: creditedMaxRef.current,
            totalLocations: bookRef.current?.locations.length() || initialTotal || 1,
            currentCfi: movedRef.current && turnedSinceShownRef.current && !otherTabMovedOn() ? lastCfiRef.current ?? undefined : undefined
          });
        }
      } finally {
        leftRef.current = true;
        router.push(href);
      }
    }
    function onClick(e: MouseEvent) {
      const anchor = (e.target as HTMLElement | null)?.closest?.("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (href !== `/kid/${childId}`) return;
      e.preventDefault();
      e.stopPropagation();
      void leave(href);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [bookId, childId, initialTotal, router]);

  function retry() {
    setLoadError(null);
    setStatus("Loading book…");
    // Force re-run by toggling a key would be cleaner, but we re-trigger via location
    window.location.reload();
  }


  async function runTurn(direction: "next" | "prev") {
    const rendition = renditionRef.current;
    const book = bookRef.current;
    if (!rendition || !book) return;
    dirRef.current = direction === "next" ? 1 : -1;
    turningRef.current = true;
    pendingDirRef.current = dirRef.current;
    if (direction === "next") await rendition.next();
    else await rendition.prev();
    const loc = rendition.currentLocation();
    const cfi = loc?.start?.cfi;
    if (!cfi) return;
    const idx = book.locations.locationFromCfi(cfi);
    const safe = Number.isFinite(idx) ? Math.max(0, idx) : 0;
    // High-water mark is raised by the dwell timer in the relocated handler.
    void safe;
    // Hold the next turn until this one has been reported. The timer is only a safety net for
    // a report that never comes; it must stay longer than a slow device needs to draw a page.
    if (!turningRef.current) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, 1500);
      function done() {
        clearTimeout(timer);
        if (turnDoneRef.current === done) turnDoneRef.current = null;
        resolve();
      }
      turnDoneRef.current = done;
    });
    if (turningRef.current) {
      turningRef.current = false;
      dirRef.current = 1;
    }
  }

  function updateFromRendition(direction: "next" | "prev"): Promise<void> {
    // Turns run one at a time. epub.js reads the location only after every queued turn has
    // run, so overlapping turns would all report the final page and most would not be counted.
    // Quick taps wait their turn; if more than 8 are waiting the extra taps are dropped.
    if (turnQueuedRef.current >= 8) return Promise.resolve();
    turnQueuedRef.current += 1;
    const run = turnChainRef.current
      .then(() => runTurn(direction))
      .catch(() => {})
      .then(() => {
        turnQueuedRef.current -= 1;
      });
    turnChainRef.current = run;
    return run;
  }

  turnRef.current = (dir) => void updateFromRendition(dir);

  function onTouchStart(e: React.TouchEvent) {
    const t = e.changedTouches[0];
    if (!t) return;
    swipeRef.current = { x: t.clientX, y: t.clientY };
  }

  function onTouchEnd(e: React.TouchEvent) {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    void updateFromRendition(dx < 0 ? "next" : "prev");
  }

  function stepSize(dir: -1 | 1) {
    const idx = SIZES.indexOf(size);
    const next = SIZES[idx + dir];
    if (next === undefined) return;
    turnsFwdRef.current = 0;
    locsFwdRef.current = 0;
    turnsBackRef.current = 0;
    locsBackRef.current = 0;
    setSize(next);
  }

  // The server's book length, the same number kid home and the parent page show. The count
  // this browser makes with epub.js differs by a few locations, so it is only the fallback.
  const pctBase = initialTotal || locTotal;
  // Display only: current place in the book, using the same bookPercent as the home cards.
  // pctBase is the stored (or generated) location count, not the visual "of M" page total.
  const bookPct = bookPercent(atLoc, pctBase);
  const readDelta = Math.max(0, highest - startLocation);

  const active = items.filter((r) => r.status === "active");
  const unlocked = items.filter((r) => r.status === "unlocked");

  let rewardAhead = "";
  // P96: the nearest active page goal, for the "Counted: X of Y" line.
  let countedGoal: { left: number; current: number; target: number } | null = null;
  {
    let best: { left: number; face: string; type: string } | null = null;
    for (const r of active) {
      const target = targetOf(r, pctBase);
      const raw =
        r.criteria_type === "daily_streak"
          ? streakNow(r, readDelta)
          : isRead(r)
            ? Math.max(0, (r.scope === "any" ? readAcross : readThis) - readBase(r)) + readDelta
            : highest;
      const current = target > 0 ? Math.min(Math.max(raw, 0), target) : 0;
      // A finish-book goal is met at the last location (index total - 1), one before the count.
      const left = target > 0 ? Math.max(0, target - (r.criteria_type === "finish_book" ? 1 : 0) - current) : 0;
      if (target <= 0) continue;
      if (!best || left < best.left) best = { left, face: r.face_value, type: r.criteria_type ?? "" };
      if (r.criteria_type === "total_pages" && (!countedGoal || left < countedGoal.left)) countedGoal = { left, current, target };
    }
    if (best) {
      const { left, face, type } = best;
      if (left === 0) rewardAhead = `Ready to unlock ${face}`;
      else if (type === "daily_streak")
        rewardAhead = left === 1 ? `1 more day to ${face}` : `${left} more days to ${face}`;
      else if (type === "finish_book")
        rewardAhead = `${pagesText(left)} to finish and unlock ${face}`;
      else rewardAhead = `${pagesText(left)} to ${face}`;
    }
  }

  const overdueCount = assignments.filter((assignment) => {
    const target =
      assignment.criteria_type === "finish_book"
        ? pctBase
        : Number(assignment.pages ?? 0);
    const done = target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
    return !done && !!assignment.due_date && assignment.due_date < today;
  }).length;

  const allDone = assignments.length > 0 && assignments.every((assignment) => {
    const target =
      assignment.criteria_type === "finish_book"
        ? pctBase
        : Number(assignment.pages ?? 0);
    return target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
  });

  const pageStatus = overdueCount > 0 ? "overdue" : allDone ? "unlocked" : "";
  const sizeIdx = SIZES.indexOf(size);

  return (
    <div className={["reader-shell", focus && "reader-focus", night && "night"].filter(Boolean).join(" ")}>
      {/* P97: the hint slot is always there (outside Focus), so a hint appearing or clearing moves nothing.
          4rem holds three lines of the muted text (3 x 1.5 x 0.875rem), the longest hint at a 370px column. */}
      {!focus && (
        <div role="status" data-hint-slot="" style={{ margin: "0.25rem 0" }}>
          {pickHint(hintKind, hint, hintBack) && (
            <p className="muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {pickHint(hintKind, hint, hintBack)}
            </p>
          )}
        </div>
      )}

      {!focus && (
        <div className="reader-status">
          <div>
            {locTotal === 0 || !pagesReady ? (
              <p>Loading pages…</p>
            ) : (
              <>
              <p className={pageStatus}>
                Page {page}
              </p>
              <p className="muted" style={{ margin: "0.1rem 0", overflowWrap: "anywhere" }}>
                {countedText(countedGoal, todayPages + readDelta, { done: goalDone, afterGoal: goalDoneThisVisit })}
              </p>
              {pctBase > 0 && (
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={bookPct}
                  aria-label="Book progress"
                  style={{ height: 6, margin: "0.25rem 0 0" }}
                >
                  <div className="progress-fill" style={{ width: `${bookPct}%` }} />
                </div>
              )}
              </>
            )}
            {rewardAhead ? (
              <p className="muted">{rewardAhead}</p>
            ) : unlocked.length > 0 && active.length === 0 ? (
              <p className="unlocked">Unlocked: {unlocked.map((r) => r.face_value).join(", ")}</p>
            ) : null}
          </div>
          {(assignments.length > 0 || active.length > 0) && (
            <button type="button" className="btn btn-secondary btn-sm"
              onClick={() => setShowDetails((v) => !v)}>
              {showDetails ? "Hide" : "Show"} progress & rewards
            </button>
          )}
        </div>
      )}
      {!focus && showDetails && assignments.length > 0 && (
        <div className="banner">
          <p className="muted">
            {countText(assignments.length, "assignment")}{" · "}
            <span className={overdueCount > 0 ? "overdue" : "unlocked"}>
              {overdueCount} overdue
            </span>
          </p>
          {assignments.map((assignment) => {
            const target =
              assignment.criteria_type === "finish_book"
                ? pctBase
                : Number(assignment.pages ?? 0);
            const current = target > 0 ? Math.min(highest, target) : highest;
            const done = target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
            const overdue = !done && !!assignment.due_date && assignment.due_date < today;
            const fill = assignment.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((current / target) * 100) : 0;
            const goal =
              assignment.criteria_type === "finish_book"
                ? "Finish this book"
                : `Read ${countText(assignment.pages, "page")}`;
            const due = dueLabel(assignment.due_date, today, done);
            const statusClass = done ? "unlocked" : overdue ? "overdue" : "";
            return (
              <div key={assignment.id} className="reward-track">
                <p className={statusClass}>
                  {assignment.class_name}: {assignment.title} · {goal}
                  {due ? ` · ${due}` : ""}
                </p>
                <div className="progress-meta" style={{ display: "block" }}>
                  <span className={statusClass}>
                    {done ? "done" : goalProgressLabel(assignment.criteria_type, current, target)}
                  </span>
                  {!done && target > 0 && (
                    <div style={{ display: "block", marginTop: "0.2rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                  )}
                </div>
                {!done && target > 0 && (
                  <div className="progress-bar">
                    <div className="progress-fill" style={{ width: `${fill}%` }} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!focus && showDetails && active.length > 0 && (
        <div className="banner">
          {active.map((r) => {
            const target = targetOf(r, pctBase);
            const raw =
              r.criteria_type === "daily_streak"
                ? streakNow(r, readDelta)
                : isRead(r)
                  ? Math.max(0, (r.scope === "any" ? readAcross : readThis) - readBase(r)) + readDelta
                  : highest;
            const current = target > 0 ? Math.min(Math.max(raw, 0), target) : 0;
            const fill = r.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((current / target) * 100) : 0;
            return (
              <div key={r.id} className="reward-track">
                <p>
                  {goalLabel(r)} → <strong>{r.face_value}</strong>
                </p>
                {target > 0 && (
                  <>
                    <div className="progress-meta" style={{ display: "block" }}>
                      <span>
                        {goalProgressLabel(r.criteria_type ?? "", current, target)}
                        {r.criteria_type === "daily_streak" ? " days" : ""}
                      </span>
                      <div style={{ display: "block", marginTop: "0.2rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${fill}%` }} />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {loadError ? (
        <div className="banner" style={{ borderColor: "var(--bad)" }}>
          <p>Could not open the book: {loadError}</p>
          <p className="muted" style={{ margin: "0.35rem 0" }}>
            The book source may be temporarily unavailable. You can try again, or pick a different book.
          </p>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.4rem" }}>
            <button type="button" className="btn" onClick={retry}>Try again</button>
            <a href={`/kid/${childId}`} className="btn secondary">Try a different book</a>
          </div>
        </div>
      ) : !focus && status ? <p>{status}</p> : null}
      {!focus && (
      <div className="reader-tools">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => stepSize(-1)} disabled={sizeIdx <= 0}>
          A−
        </button>
        <span className="size">{size}%</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => stepSize(1)} disabled={sizeIdx >= SIZES.length - 1}>
          A+
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setNight((on) => !on)}>
          {night ? "Light" : "Night"}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={enterFocus}>Focus</button>
      </div>
      )}
      {focus && (
        <>
          <div className="exit-focus-spacer" />
          <button type="button" className="exit-focus" onClick={(e) => { e.stopPropagation(); exitFocus(); }}>
            Exit focus
          </button>
        </>
      )}
      <div className="reader-stage">
        <div ref={hostRef} className={night ? "reader night" : "reader"} />
        <div
          className="gesture-layer"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onClick={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x < rect.width * 0.28) void updateFromRendition("prev");
            else if (x > rect.width * 0.72) void updateFromRendition("next");
          }}
          aria-hidden="true"
        />
      </div>
      {focus && (
        <div className="focus-bar">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void updateFromRendition("prev")}>
            Previous
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void updateFromRendition("next")}>
            Next
          </button>
        </div>
      )}
      {!focus && (
      <div className="nav">
        <button type="button" className="btn btn-lg" onClick={() => void updateFromRendition("prev")}>
          Previous
        </button>
        <button type="button" className="btn btn-lg" onClick={() => void updateFromRendition("next")}>
          Next
        </button>
      </div>
      )}
      {justUnlocked.length > 0 && (
        <div className="modal" onClick={() => setJustUnlocked([])}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <p style={{ fontSize: "2rem", margin: "0 0 0.25rem" }}>\ud83c\udf89</p>
            <h2>Reward unlocked!</h2>
            {justUnlocked.map((value) => (
              <p key={value} style={{ color: "var(--ink)", fontWeight: 600 }}>
                {value}
              </p>
            ))}
            <p className="muted">
              {items.some((r) => justUnlocked.includes(r.face_value) && Number(r.cost_cents) > 0)
                ? "Charged to the family balance. Nice work."
                : "Nice work."}
            </p>
            <button type="button" className="btn" onClick={() => setJustUnlocked([])}>
              Keep reading
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
