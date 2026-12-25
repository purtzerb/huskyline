/**
 * What the H2D tells, in plain values. Where each bit comes from: DeviceManager.cpp and DevPrintOptions.cpp of Bambu Studio
 * 2.9.2, and pybambu of ha-bambulab.
 */

/** A bit, or some, of a long number written in hexadecimal. Null when the printer does not tell it. */
const bits = (hex, at, count = 1) => (typeof hex === 'string' && /^[0-9a-f]+$/i.test(hex) ? Number((BigInt(`0x${hex}`) >> BigInt(at)) & ((1n << BigInt(count)) - 1n)) : null);
const flag = (hex, at) => (bits(hex, at) === null ? null : bits(hex, at) === 1);
/** Two temperatures in one number: now in the lower half, wanted in the upper. */
const heat = packed => ({now: packed & 0xffff, wanted: packed >>> 16});

/** The printer counts its nozzles from the right. */
const SIDES = ['right', 'left'];
export const BUSY = ['PREPARE', 'RUNNING', 'PAUSE', 'SLICING'];
/** What it reports after a print was stopped, which is no fault. */
const CANCELLED = 0x0300400c;

const code = (...numbers) => numbers.flatMap(n => [n >>> 16, n & 0xffff]).map(n => n.toString(16).toUpperCase().padStart(4, '0')).join('_');
const colour = rgba => (/^[0-9A-F]{8}$/i.test(rgba ?? '') && !/00$/.test(rgba) ? `#${rgba.slice(0, 6)}` : null);

const spoolOf = (tray, more) => ({
  ...more, material: tray.tray_type, name: tray.tray_sub_brands || tray.tray_type, id: tray.tray_info_idx, colour: colour(tray.tray_color),
  // Only spools with Bambu's own tag are measured.
  ...(tray.remain > 0 && tray.tray_weight > 0 && {gramsLeft: Math.round(tray.remain / 100 * tray.tray_weight)}),
});

/** Every loaded spool, with the nozzle it feeds and the number the printer knows it by. */
const spoolsOf = report => [
  ...(report.ams?.ams ?? []).flatMap(unit => {
    const own = Number(unit.id);
    // The printer also counts what is there. Its count for single slots (AMS HT) is not known well enough to use.
    const there = t => own >= 128 || (bits(report.ams.ams_exist_bits, own) !== 0 && bits(report.ams.tray_exist_bits, own * 4 + Number(t.id)) !== 0);
    return (unit.tray ?? []).filter(t => t.tray_type && there(t)).map(t => spoolOf(t, {
      // A unit with a single slot (AMS HT) counts from 128.
      tray: own >= 128 ? own : own * 4 + Number(t.id), unit: own, slot: Number(t.id),
      where: own >= 128 ? `AMS HT ${own - 127}` : `AMS ${String.fromCharCode(65 + own)}${Number(t.id) + 1}`,
      nozzle: SIDES[bits(unit.info, 8, 4)] ?? null,
    }));
  }),
  ...(report.vir_slot ?? []).filter(t => t.tray_type).map(t => spoolOf(t, {tray: Number(t.id), unit: Number(t.id), slot: 0, where: `spool holder (${Number(t.id) === 254 ? 'left' : 'right'})`, nozzle: Number(t.id) === 254 ? 'left' : 'right'})),
];

export const readState = (report, info) => {
  const {device = {}, stat} = report;
  const own = info?.module?.find(m => m.name === 'ota');
  const nozzle = i => {
    const [now, fitted] = [device.extruder?.info?.find(e => e.id === i), device.nozzle?.info?.find(n => n.id === i)];
    return {...(now && heat(now.temp)), diameter: fitted?.diameter ?? null, type: fitted?.type ?? null};
  };
  // The upper half of a message's code says how bad it is: 1 and 2 stop a print, 3 and 4 are remarks such as upkeep due.
  const faults = [
    ...(report.print_error && report.print_error !== CANCELLED ? [{code: code(report.print_error), serious: true}] : []),
    ...(report.hms ?? []).map(h => ({code: code(h.attr, h.code), serious: h.code >>> 16 <= 2})),
  ].map(f => ({...f, meaning: `https://wiki.bambulab.com/en/h2/troubleshooting/hmscode/${f.code}`}));
  // Newer firmware packs what the printer looks at into one number; older ones name it.
  const watches = at => (report.xcam?.cfg === undefined ? null : ((report.xcam.cfg >>> at) & 1) === 1);
  return {
    model: own?.product_name ?? null,
    firmware: own?.sw_ver ?? null,
    // When the printer wants signed commands, only Bambu's own programs can control it.
    canBeControlled: flag(report.fun, 29) === null ? null : !flag(report.fun, 29),
    state: report.gcode_state ?? null,
    job: report.subtask_name || null,
    percent: report.mc_percent ?? null,
    layer: report.layer_num ?? null,
    layers: report.total_layer_num ?? null,
    minutesLeft: report.mc_remaining_time ?? null,
    nozzles: {left: nozzle(1), right: nozzle(0)},
    bed: device.bed?.info ? heat(device.bed.info.temp) : {now: report.bed_temper, wanted: report.bed_target_temper},
    chamber: device.ctc?.info ? heat(device.ctc.info.temp) : {now: report.chamber_temper},
    spools: spoolsOf(report),
    // Front door, top cover and both side doors.
    door: bits(stat, 23, 4) === null ? null : bits(stat, 23, 4) ? 'open' : 'closed',
    light: report.lights_report?.some(l => l.node.startsWith('chamber_light') && l.mode === 'on') ?? null,
    liveView: /^rtsps:/.test(report.ipcam?.rtsp_url ?? '') ? 'on' : 'off',
    usbStick: bits(report.aux, 12, 2) === null ? null : bits(report.aux, 12, 2) === 1,
    /** What the printer looks at by itself. Null where this firmware does not say. */
    ownChecks: {
      somethingOnThePlate: flag(report.fun2, 13) ? watches(21) : null,
      plateInPlace: watches(20),
      spaghetti: watches(7) ?? report.xcam?.printing_monitor ?? report.xcam?.spaghetti_detector ?? null,
      kindOfPlate: report.xcam?.buildplate_marker_detector ?? null,
    },
    faults,
  };
};
