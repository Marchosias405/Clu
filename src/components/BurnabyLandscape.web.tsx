// A small, resolution-independent view across the Academic Quadrangle.
// The sun has its own square viewport to stay circular on wide screens.
function Fir({ x, y, size = 1, dark = false }: { x: number; y: number; size?: number; dark?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`} strokeWidth={2.8 / size}>
      <path d="M-5 -53V0H5V-53" fill="#f8deb6" />
      <path fill={dark ? '#88b5a0' : '#d5e8ce'}
        d="M0 -158L-27 -105Q-23 -101 -16 -101L-37 -65Q-31 -60 -22 -60L-46 -24Q0 -11 46 -24L22 -60Q31 -60 37 -65L16 -101Q23 -101 27 -105Z" />
      <path d="M0 -132V-20M-16 -101Q0 -96 16 -101M-22 -60Q0 -53 22 -60" />
    </g>
  );
}

function Quadrangle() {
  return (
    <g strokeWidth="2.4">
      {/* Open colonnade and continuous band of windows. */}
      <path d="M132 480H686V533H132Z" fill="#fff1d8" />
      <path d="M132 490H686V516H132Z" fill="#d4e8e5" />
      {Array.from({ length: 13 }, (_, i) => (
        <path key={i} d={`M${148 + i * 42} 490v26`} />
      ))}
      <path d="M132 524H686M132 533H686V540H132" fill="#ebc5a1" />
      {[169, 264, 359, 454, 549, 644].map(x => (
        <path key={x} d={`M${x} 540h28l-5 9v44h-18v-44Z`} fill="#fff1d8" />
      ))}
      <path d="M187 595H685M281 603H616" />
    </g>
  );
}

export default function BurnabyLandscape() {
  return (
    <div aria-hidden="true" className="clu-landscape">
      <svg viewBox="-100 -100 200 200" className="clu-sun">
        <circle r="65" fill="#ffcc68" />
        {Array.from({ length: 16 }, (_, i) => (
          <path key={i} transform={`rotate(${i * 22.5})`} d={i % 2 ? 'M0 -81v-7' : 'M0 -81v-16'} />
        ))}
      </svg>
      <svg viewBox="0 0 1600 1000" preserveAspectRatio="none" width="100%" height="100%">
        {/* A few low clouds and birds over the North Shore Mountains. */}
        <g fill="#fffdf6">
          <path d="M-6 163H147C148 149 135 140 121 143A23 23 0 0 0 90 128A44 44 0 0 0 6 141Q-2 139 -6 144Z" />
          <path d="M416 134Q415 112 438 114A24 24 0 0 1 474 95A41 41 0 0 1 552 107Q577 102 584 119Q600 118 601 134Z" />
          <path d="M686 218Q688 196 708 199A32 32 0 0 1 766 192A22 22 0 0 1 799 202Q820 200 821 218Z" />
          <path d="M1370 260Q1370 235 1401 237A38 38 0 0 1 1470 224A23 23 0 0 1 1504 241Q1526 238 1530 260Z" />
        </g>
        <path d="M447 150H526M540 150H555M719 232H788M63 178H108M1399 275H1445" />
        <path d="M365 219q11 0 18 11q5 -12 18 -14M419 196q8 -2 15 8q4 -8 14 -10M423 250q6 0 12 7q4 -9 13 -10" />
        {/* Layered ridgelines, with just a few snow breaks on each peak. */}
        <path fill="#e1ebe9" d="M-6 392L80 301L139 361L172 350L266 426L362 306L414 349L456 321L542 225L628 327L652 322L780 445L921 284L1072 386L1250 260L1380 382L1480 308L1606 416V606H-6Z" />
        <path fill="#fffef8" d="M33 351L80 301L131 353L98 344L84 359L73 335L54 353Z
          M463 313L542 225L622 320L584 303L562 328L537 300L515 319L511 288L490 308Z
          M1428 346L1480 308L1551 369L1505 350L1488 359L1473 337L1451 348Z" />
        <path d="M542 225L535 257L541 274L537 300M562 328L574 350L570 361L600 394M1505 349L1519 379" />
        <path fill="#c6dcd8" d="M-6 497L167 384L197 393L249 345L320 414L386 354L409 372L435 363L544 457L666 368L724 412L839 300L903 380L999 360L1072 465L1239 355L1355 476L1412 424L1440 427L1606 354V611H-6Z" />
        <path d="M249 345L246 374L269 392L268 409M435 363L428 387L441 406M666 368L671 395L656 421M320 414L295 440M1440 427L1510 481" />
        <path d="M-6 422Q112 422 252 493Q427 398 552 466Q690 410 850 450Q1100 535 1398 469Q1526 423 1606 446V610H-6Z" fill="#e0eaca" />
        <path d="M-6 564Q241 493 446 562Q634 492 774 504Q1070 539 1260 491Q1450 451 1606 527V630H-6Z" fill="#b9d6bc" />
        <Quadrangle />
        {/* Reflection pool and its stepping stones. */}
        <path d="M-6 595H1606V803H-6Z" fill="#e8efce" />
        <path d="M316 617H908L1205 764H38Z" fill="#c9e9e4" />
        <path d="M290 617L8 764M341 658H388M393 706H524M536 706H561M272 730H336M554 648H600M583 663H638M433 629H480M677 724H764"
          stroke="#628e8b" />
        <g fill="#fff8e7">
          {[0, 1, 2, 3, 4, 5].map(i => (
            <path key={i} transform={`translate(${254 + i * 65} 673)`} d="M0 0h51l5 10h-61ZM-5 10v5h61v-5" />
          ))}
        </g>
        <path d="M466 641H522L511 628L495 623L481 626Z" fill="#efcfb2" />
        <path d="M463 648H487M507 648H515" />
        <path d="M-6 594Q109 538 297 617L-6 785ZM622 617Q753 540 983 567L1453 513L1606 551V818L900 800Z" fill="#e2ebcd" />
        <Fir x={8} y={587} size={1.07} />
        <Fir x={180} y={602} size={1.22} />
        <Fir x={83} y={616} size={1.63} dark />
        <Fir x={717} y={595} size={1.04} />
        <Fir x={802} y={602} size={1.57} dark />
        <Fir x={1536} y={581} size={1.46} />
        <Fir x={1439} y={607} size={1.13} dark />
        <path d="M-6 645Q60 643 132 671L-6 745ZM697 666Q756 637 872 642L1606 616V783H917Z" fill="#cee2be" />
        <path d="M-6 657Q8 611 42 632Q75 601 93 642Q116 635 122 664H-6M692 650Q696 627 717 632Q728 602 752 622Q787 580 815 629Q835 623 847 650ZM1420 619Q1423 597 1456 599Q1480 560 1509 600Q1528 586 1549 611Q1579 578 1606 604V619Z" fill="#91bfa0" />
        {/* The foreground walkway leaves the whole route clear for Clu. */}
        <path d="M-6 758H1606V1006H-6Z" fill="#fff1db" />
        <path d="M-6 781H1606M274 781L285 758M661 781L650 758M1470 781L1444 758" />
        <path d="M84 843H123M139 843H145M539 916H613M379 824H404M706 856H763M286 947H312M1481 872H1550M1516 892H1541"
          stroke="#d2ab88" />
        <path d="M-6 913Q88 889 211 1006H-6ZM1280 1006Q1453 866 1606 863V1006Z" fill="#dbe8c6" />
        <path d="M43 913q-2 -26 -19 -39q20 3 29 31q3 -24 20 -28q-9 11 -9 35
          M1453 910q2 -27 -15 -41q20 2 25 25q0 -33 26 -48q-12 18 -12 45q10 -15 23 -15q-12 10 -14 24"
          fill="#9cc4a6" />
        <path d="M112 976l-9 -14M122 975v-21M132 974l8 -14M1390 970l-4 -12M1399 968l2 -18M1408 967l7 -10" />
      </svg>
    </div>
  );
}
