// GENERATED from FarolPipeline.dfy by scripts/build-verified.mjs. Do not edit; run `bun run build:verified`.
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);

// node_modules/bignumber.js/bignumber.js
var require_bignumber = __commonJS(function(exports, module) {
  (function(globalObject) {
    var BigNumber, isNumeric = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i, { ceil: mathceil, floor: mathfloor } = Math, bignumberError = "[BigNumber Error] ", tooManyDigits = bignumberError + "Number primitive has more than 15 significant digits: ", BASE = 100000000000000, LOG_BASE = 14, MAX_SAFE_INTEGER = 9007199254740991, POWS_TEN = [1, 10, 100, 1000, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 10000000000, 100000000000, 1000000000000, 10000000000000], SQRT_BASE = 1e7, MAX = 1e9;
    function clone(configObject) {
      var div, convertBase, parseNumeric, P = BigNumber.prototype = { constructor: BigNumber, toString: null, valueOf: null }, ONE = new BigNumber(1), DECIMAL_PLACES = 20, ROUNDING_MODE = 4, TO_EXP_NEG = -7, TO_EXP_POS = 21, MIN_EXP = -1e7, MAX_EXP = 1e7, CRYPTO = false, MODULO_MODE = 1, POW_PRECISION = 0, FORMAT = {
        prefix: "",
        groupSize: 3,
        secondaryGroupSize: 0,
        groupSeparator: ",",
        decimalSeparator: ".",
        fractionGroupSize: 0,
        fractionGroupSeparator: " ",
        suffix: ""
      }, ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz", alphabetHasNormalDecimalDigits = true;
      function BigNumber(v, b) {
        var alphabet, c, caseChanged, e, i, isNum, len, str, x = this;
        if (!(x instanceof BigNumber))
          return new BigNumber(v, b);
        if (b == null) {
          if (v && v._isBigNumber === true) {
            x.s = v.s;
            if (!v.c || v.e > MAX_EXP) {
              x.c = x.e = null;
            } else if (v.e < MIN_EXP) {
              x.c = [x.e = 0];
            } else {
              x.e = v.e;
              x.c = v.c.slice();
            }
            return;
          }
          if ((isNum = typeof v == "number") && v * 0 == 0) {
            x.s = 1 / v < 0 ? (v = -v, -1) : 1;
            if (v === ~~v) {
              for (e = 0, i = v;i >= 10; i /= 10, e++)
                ;
              if (e > MAX_EXP) {
                x.c = x.e = null;
              } else {
                x.e = e;
                x.c = [v];
              }
              return;
            }
            str = String(v);
          } else {
            if (!isNumeric.test(str = String(v)))
              return parseNumeric(x, str, isNum);
            x.s = str.charCodeAt(0) == 45 ? (str = str.slice(1), -1) : 1;
          }
          if ((e = str.indexOf(".")) > -1)
            str = str.replace(".", "");
          if ((i = str.search(/e/i)) > 0) {
            if (e < 0)
              e = i;
            e += +str.slice(i + 1);
            str = str.substring(0, i);
          } else if (e < 0) {
            e = str.length;
          }
        } else {
          intCheck(b, 2, ALPHABET.length, "Base");
          if (b == 10 && alphabetHasNormalDecimalDigits) {
            x = new BigNumber(v);
            return round(x, DECIMAL_PLACES + x.e + 1, ROUNDING_MODE);
          }
          str = String(v);
          if (isNum = typeof v == "number") {
            if (v * 0 != 0)
              return parseNumeric(x, str, isNum, b);
            x.s = 1 / v < 0 ? (str = str.slice(1), -1) : 1;
            if (BigNumber.DEBUG && str.replace(/^0\.0*|\./, "").length > 15) {
              throw Error(tooManyDigits + v);
            }
          } else {
            x.s = str.charCodeAt(0) === 45 ? (str = str.slice(1), -1) : 1;
          }
          alphabet = ALPHABET.slice(0, b);
          e = i = 0;
          for (len = str.length;i < len; i++) {
            if (alphabet.indexOf(c = str.charAt(i)) < 0) {
              if (c == ".") {
                if (i > e) {
                  e = len;
                  continue;
                }
              } else if (!caseChanged) {
                if (str == str.toUpperCase() && (str = str.toLowerCase()) || str == str.toLowerCase() && (str = str.toUpperCase())) {
                  caseChanged = true;
                  i = -1;
                  e = 0;
                  continue;
                }
              }
              return parseNumeric(x, String(v), isNum, b);
            }
          }
          isNum = false;
          str = convertBase(str, b, 10, x.s);
          if ((e = str.indexOf(".")) > -1)
            str = str.replace(".", "");
          else
            e = str.length;
        }
        for (i = 0;str.charCodeAt(i) === 48; i++)
          ;
        for (len = str.length;str.charCodeAt(--len) === 48; )
          ;
        if (str = str.slice(i, ++len)) {
          len -= i;
          if (isNum && BigNumber.DEBUG && len > 15 && (v > MAX_SAFE_INTEGER || v !== mathfloor(v))) {
            throw Error(tooManyDigits + x.s * v);
          }
          if ((e = e - i - 1) > MAX_EXP) {
            x.c = x.e = null;
          } else if (e < MIN_EXP) {
            x.c = [x.e = 0];
          } else {
            x.e = e;
            x.c = [];
            i = (e + 1) % LOG_BASE;
            if (e < 0)
              i += LOG_BASE;
            if (i < len) {
              if (i)
                x.c.push(+str.slice(0, i));
              for (len -= LOG_BASE;i < len; ) {
                x.c.push(+str.slice(i, i += LOG_BASE));
              }
              i = LOG_BASE - (str = str.slice(i)).length;
            } else {
              i -= len;
            }
            for (;i--; str += "0")
              ;
            x.c.push(+str);
          }
        } else {
          x.c = [x.e = 0];
        }
      }
      BigNumber.clone = clone;
      BigNumber.ROUND_UP = 0;
      BigNumber.ROUND_DOWN = 1;
      BigNumber.ROUND_CEIL = 2;
      BigNumber.ROUND_FLOOR = 3;
      BigNumber.ROUND_HALF_UP = 4;
      BigNumber.ROUND_HALF_DOWN = 5;
      BigNumber.ROUND_HALF_EVEN = 6;
      BigNumber.ROUND_HALF_CEIL = 7;
      BigNumber.ROUND_HALF_FLOOR = 8;
      BigNumber.EUCLID = 9;
      BigNumber.config = BigNumber.set = function(obj) {
        var p, v;
        if (obj != null) {
          if (typeof obj == "object") {
            if (obj.hasOwnProperty(p = "DECIMAL_PLACES")) {
              v = obj[p];
              intCheck(v, 0, MAX, p);
              DECIMAL_PLACES = v;
            }
            if (obj.hasOwnProperty(p = "ROUNDING_MODE")) {
              v = obj[p];
              intCheck(v, 0, 8, p);
              ROUNDING_MODE = v;
            }
            if (obj.hasOwnProperty(p = "EXPONENTIAL_AT")) {
              v = obj[p];
              if (v && v.pop) {
                intCheck(v[0], -MAX, 0, p);
                intCheck(v[1], 0, MAX, p);
                TO_EXP_NEG = v[0];
                TO_EXP_POS = v[1];
              } else {
                intCheck(v, -MAX, MAX, p);
                TO_EXP_NEG = -(TO_EXP_POS = v < 0 ? -v : v);
              }
            }
            if (obj.hasOwnProperty(p = "RANGE")) {
              v = obj[p];
              if (v && v.pop) {
                intCheck(v[0], -MAX, -1, p);
                intCheck(v[1], 1, MAX, p);
                MIN_EXP = v[0];
                MAX_EXP = v[1];
              } else {
                intCheck(v, -MAX, MAX, p);
                if (v) {
                  MIN_EXP = -(MAX_EXP = v < 0 ? -v : v);
                } else {
                  throw Error(bignumberError + p + " cannot be zero: " + v);
                }
              }
            }
            if (obj.hasOwnProperty(p = "CRYPTO")) {
              v = obj[p];
              if (v === !!v) {
                if (v) {
                  if (typeof crypto != "undefined" && crypto && (crypto.getRandomValues || crypto.randomBytes)) {
                    CRYPTO = v;
                  } else {
                    CRYPTO = !v;
                    throw Error(bignumberError + "crypto unavailable");
                  }
                } else {
                  CRYPTO = v;
                }
              } else {
                throw Error(bignumberError + p + " not true or false: " + v);
              }
            }
            if (obj.hasOwnProperty(p = "MODULO_MODE")) {
              v = obj[p];
              intCheck(v, 0, 9, p);
              MODULO_MODE = v;
            }
            if (obj.hasOwnProperty(p = "POW_PRECISION")) {
              v = obj[p];
              intCheck(v, 0, MAX, p);
              POW_PRECISION = v;
            }
            if (obj.hasOwnProperty(p = "FORMAT")) {
              v = obj[p];
              if (typeof v == "object")
                FORMAT = v;
              else
                throw Error(bignumberError + p + " not an object: " + v);
            }
            if (obj.hasOwnProperty(p = "ALPHABET")) {
              v = obj[p];
              if (typeof v == "string" && !/^.?$|[+\-.\s]|(.).*\1/.test(v)) {
                alphabetHasNormalDecimalDigits = v.slice(0, 10) == "0123456789";
                ALPHABET = v;
              } else {
                throw Error(bignumberError + p + " invalid: " + v);
              }
            }
          } else {
            throw Error(bignumberError + "Object expected: " + obj);
          }
        }
        return {
          DECIMAL_PLACES,
          ROUNDING_MODE,
          EXPONENTIAL_AT: [TO_EXP_NEG, TO_EXP_POS],
          RANGE: [MIN_EXP, MAX_EXP],
          CRYPTO,
          MODULO_MODE,
          POW_PRECISION,
          FORMAT,
          ALPHABET
        };
      };
      BigNumber.isBigNumber = function(v) {
        if (!v || v._isBigNumber !== true)
          return false;
        if (!BigNumber.DEBUG)
          return true;
        var i, n, { c, e, s } = v;
        out:
          if ({}.toString.call(c) == "[object Array]") {
            if ((s === 1 || s === -1) && e >= -MAX && e <= MAX && e === mathfloor(e)) {
              if (c[0] === 0) {
                if (e === 0 && c.length === 1)
                  return true;
                break out;
              }
              i = (e + 1) % LOG_BASE;
              if (i < 1)
                i += LOG_BASE;
              if (String(c[0]).length == i) {
                for (i = 0;i < c.length; i++) {
                  n = c[i];
                  if (n < 0 || n >= BASE || n !== mathfloor(n))
                    break out;
                }
                if (n !== 0)
                  return true;
              }
            }
          } else if (c === null && e === null && (s === null || s === 1 || s === -1)) {
            return true;
          }
        throw Error(bignumberError + "Invalid BigNumber: " + v);
      };
      BigNumber.maximum = BigNumber.max = function() {
        return maxOrMin(arguments, -1);
      };
      BigNumber.minimum = BigNumber.min = function() {
        return maxOrMin(arguments, 1);
      };
      BigNumber.random = function() {
        var pow2_53 = 9007199254740992;
        var random53bitInt = Math.random() * pow2_53 & 2097151 ? function() {
          return mathfloor(Math.random() * pow2_53);
        } : function() {
          return (Math.random() * 1073741824 | 0) * 8388608 + (Math.random() * 8388608 | 0);
        };
        return function(dp) {
          var a, b, e, k, v, i = 0, c = [], rand = new BigNumber(ONE);
          if (dp == null)
            dp = DECIMAL_PLACES;
          else
            intCheck(dp, 0, MAX);
          k = mathceil(dp / LOG_BASE);
          if (CRYPTO) {
            if (crypto.getRandomValues) {
              a = crypto.getRandomValues(new Uint32Array(k *= 2));
              for (;i < k; ) {
                v = a[i] * 131072 + (a[i + 1] >>> 11);
                if (v >= 9000000000000000) {
                  b = crypto.getRandomValues(new Uint32Array(2));
                  a[i] = b[0];
                  a[i + 1] = b[1];
                } else {
                  c.push(v % 100000000000000);
                  i += 2;
                }
              }
              i = k / 2;
            } else if (crypto.randomBytes) {
              a = crypto.randomBytes(k *= 7);
              for (;i < k; ) {
                v = (a[i] & 31) * 281474976710656 + a[i + 1] * 1099511627776 + a[i + 2] * 4294967296 + a[i + 3] * 16777216 + (a[i + 4] << 16) + (a[i + 5] << 8) + a[i + 6];
                if (v >= 9000000000000000) {
                  crypto.randomBytes(7).copy(a, i);
                } else {
                  c.push(v % 100000000000000);
                  i += 7;
                }
              }
              i = k / 7;
            } else {
              CRYPTO = false;
              throw Error(bignumberError + "crypto unavailable");
            }
          }
          if (!CRYPTO) {
            for (;i < k; ) {
              v = random53bitInt();
              if (v < 9000000000000000)
                c[i++] = v % 100000000000000;
            }
          }
          k = c[--i];
          dp %= LOG_BASE;
          if (k && dp) {
            v = POWS_TEN[LOG_BASE - dp];
            c[i] = mathfloor(k / v) * v;
          }
          for (;c[i] === 0; c.pop(), i--)
            ;
          if (i < 0) {
            c = [e = 0];
          } else {
            for (e = -1;c[0] === 0; c.splice(0, 1), e -= LOG_BASE)
              ;
            for (i = 1, v = c[0];v >= 10; v /= 10, i++)
              ;
            if (i < LOG_BASE)
              e -= LOG_BASE - i;
          }
          rand.e = e;
          rand.c = c;
          return rand;
        };
      }();
      BigNumber.sum = function() {
        var i = 1, args = arguments, sum = new BigNumber(args[0]);
        for (;i < args.length; )
          sum = sum.plus(args[i++]);
        return sum;
      };
      convertBase = function() {
        var decimal = "0123456789";
        function toBaseOut(str, baseIn, baseOut, alphabet) {
          var j, arr = [0], arrL, i = 0, len = str.length;
          for (;i < len; ) {
            for (arrL = arr.length;arrL--; arr[arrL] *= baseIn)
              ;
            arr[0] += alphabet.indexOf(str.charAt(i++));
            for (j = 0;j < arr.length; j++) {
              if (arr[j] > baseOut - 1) {
                if (arr[j + 1] == null)
                  arr[j + 1] = 0;
                arr[j + 1] += arr[j] / baseOut | 0;
                arr[j] %= baseOut;
              }
            }
          }
          return arr.reverse();
        }
        return function(str, baseIn, baseOut, sign, callerIsToString) {
          var alphabet, d, e, k, r, x, xc, y, i = str.indexOf("."), dp = DECIMAL_PLACES, rm = ROUNDING_MODE;
          if (i >= 0) {
            k = POW_PRECISION;
            POW_PRECISION = 0;
            str = str.replace(".", "");
            y = new BigNumber(baseIn);
            x = y.pow(str.length - i);
            POW_PRECISION = k;
            y.c = toBaseOut(toFixedPoint(coeffToString(x.c), x.e, "0"), 10, baseOut, decimal);
            y.e = y.c.length;
          }
          xc = toBaseOut(str, baseIn, baseOut, callerIsToString ? (alphabet = ALPHABET, decimal) : (alphabet = decimal, ALPHABET));
          e = k = xc.length;
          for (;xc[--k] == 0; xc.pop())
            ;
          if (!xc[0])
            return alphabet.charAt(0);
          if (i < 0) {
            --e;
          } else {
            x.c = xc;
            x.e = e;
            x.s = sign;
            x = div(x, y, dp, rm, baseOut);
            xc = x.c;
            r = x.r;
            e = x.e;
          }
          d = e + dp + 1;
          i = xc[d];
          k = baseOut / 2;
          r = r || d < 0 || xc[d + 1] != null;
          r = rm < 4 ? (i != null || r) && (rm == 0 || rm == (x.s < 0 ? 3 : 2)) : i > k || i == k && (rm == 4 || r || rm == 6 && xc[d - 1] & 1 || rm == (x.s < 0 ? 8 : 7));
          if (d < 1 || !xc[0]) {
            str = r ? toFixedPoint(alphabet.charAt(1), -dp, alphabet.charAt(0)) : alphabet.charAt(0);
          } else {
            xc.length = d;
            if (r) {
              for (--baseOut;++xc[--d] > baseOut; ) {
                xc[d] = 0;
                if (!d) {
                  ++e;
                  xc = [1].concat(xc);
                }
              }
            }
            for (k = xc.length;!xc[--k]; )
              ;
            for (i = 0, str = "";i <= k; str += alphabet.charAt(xc[i++]))
              ;
            str = toFixedPoint(str, e, alphabet.charAt(0));
          }
          return str;
        };
      }();
      div = function() {
        function multiply(x, k, base) {
          var m, temp, xlo, xhi, carry = 0, i = x.length, klo = k % SQRT_BASE, khi = k / SQRT_BASE | 0;
          for (x = x.slice();i--; ) {
            xlo = x[i] % SQRT_BASE;
            xhi = x[i] / SQRT_BASE | 0;
            m = khi * xlo + xhi * klo;
            temp = klo * xlo + m % SQRT_BASE * SQRT_BASE + carry;
            carry = (temp / base | 0) + (m / SQRT_BASE | 0) + khi * xhi;
            x[i] = temp % base;
          }
          if (carry)
            x = [carry].concat(x);
          return x;
        }
        function compare(a, b, aL, bL) {
          var i, cmp;
          if (aL != bL) {
            cmp = aL > bL ? 1 : -1;
          } else {
            for (i = cmp = 0;i < aL; i++) {
              if (a[i] != b[i]) {
                cmp = a[i] > b[i] ? 1 : -1;
                break;
              }
            }
          }
          return cmp;
        }
        function subtract(a, b, aL, base) {
          var i = 0;
          for (;aL--; ) {
            a[aL] -= i;
            i = a[aL] < b[aL] ? 1 : 0;
            a[aL] = i * base + a[aL] - b[aL];
          }
          for (;!a[0] && a.length > 1; a.splice(0, 1))
            ;
        }
        return function(x, y, dp, rm, base) {
          var cmp, e, i, more, n, prod, prodL, q, qc, rem, remL, rem0, xi, xL, yc0, yL, yz, s = x.s == y.s ? 1 : -1, xc = x.c, yc = y.c;
          if (!xc || !xc[0] || !yc || !yc[0]) {
            return new BigNumber(!x.s || !y.s || (xc ? yc && xc[0] == yc[0] : !yc) ? NaN : xc && xc[0] == 0 || !yc ? s * 0 : s / 0);
          }
          q = new BigNumber(s);
          qc = q.c = [];
          e = x.e - y.e;
          s = dp + e + 1;
          if (!base) {
            base = BASE;
            e = bitFloor(x.e / LOG_BASE) - bitFloor(y.e / LOG_BASE);
            s = s / LOG_BASE | 0;
          }
          for (i = 0;yc[i] == (xc[i] || 0); i++)
            ;
          if (yc[i] > (xc[i] || 0))
            e--;
          if (s < 0) {
            qc.push(1);
            more = true;
          } else {
            xL = xc.length;
            yL = yc.length;
            i = 0;
            s += 2;
            n = mathfloor(base / (yc[0] + 1));
            if (n > 1) {
              yc = multiply(yc, n, base);
              xc = multiply(xc, n, base);
              yL = yc.length;
              xL = xc.length;
            }
            xi = yL;
            rem = xc.slice(0, yL);
            remL = rem.length;
            for (;remL < yL; rem[remL++] = 0)
              ;
            yz = yc.slice();
            yz = [0].concat(yz);
            yc0 = yc[0];
            if (yc[1] >= base / 2)
              yc0++;
            do {
              n = 0;
              cmp = compare(yc, rem, yL, remL);
              if (cmp < 0) {
                rem0 = rem[0];
                if (yL != remL)
                  rem0 = rem0 * base + (rem[1] || 0);
                n = mathfloor(rem0 / yc0);
                if (n > 1) {
                  if (n >= base)
                    n = base - 1;
                  prod = multiply(yc, n, base);
                  prodL = prod.length;
                  remL = rem.length;
                  while (compare(prod, rem, prodL, remL) == 1) {
                    n--;
                    subtract(prod, yL < prodL ? yz : yc, prodL, base);
                    prodL = prod.length;
                    cmp = 1;
                  }
                } else {
                  if (n == 0) {
                    cmp = n = 1;
                  }
                  prod = yc.slice();
                  prodL = prod.length;
                }
                if (prodL < remL)
                  prod = [0].concat(prod);
                subtract(rem, prod, remL, base);
                remL = rem.length;
                if (cmp == -1) {
                  while (compare(yc, rem, yL, remL) < 1) {
                    n++;
                    subtract(rem, yL < remL ? yz : yc, remL, base);
                    remL = rem.length;
                  }
                }
              } else if (cmp === 0) {
                n++;
                rem = [0];
              }
              qc[i++] = n;
              if (rem[0]) {
                rem[remL++] = xc[xi] || 0;
              } else {
                rem = [xc[xi]];
                remL = 1;
              }
            } while ((xi++ < xL || rem[0] != null) && s--);
            more = rem[0] != null;
            if (!qc[0])
              qc.splice(0, 1);
          }
          if (base == BASE) {
            for (i = 1, s = qc[0];s >= 10; s /= 10, i++)
              ;
            round(q, dp + (q.e = i + e * LOG_BASE - 1) + 1, rm, more);
          } else {
            q.e = e;
            q.r = +more;
          }
          return q;
        };
      }();
      function format(n, i, rm, id) {
        var c0, e, ne, len, str;
        if (rm == null)
          rm = ROUNDING_MODE;
        else
          intCheck(rm, 0, 8);
        if (!n.c)
          return n.toString();
        c0 = n.c[0];
        ne = n.e;
        if (i == null) {
          str = coeffToString(n.c);
          str = id == 1 || id == 2 && (ne <= TO_EXP_NEG || ne >= TO_EXP_POS) ? toExponential(str, ne) : toFixedPoint(str, ne, "0");
        } else {
          n = round(new BigNumber(n), i, rm);
          e = n.e;
          str = coeffToString(n.c);
          len = str.length;
          if (id == 1 || id == 2 && (i <= e || e <= TO_EXP_NEG)) {
            for (;len < i; str += "0", len++)
              ;
            str = toExponential(str, e);
          } else {
            i -= ne + (id === 2 && e > ne);
            str = toFixedPoint(str, e, "0");
            if (e + 1 > len) {
              if (--i > 0)
                for (str += ".";i--; str += "0")
                  ;
            } else {
              i += e - len;
              if (i > 0) {
                if (e + 1 == len)
                  str += ".";
                for (;i--; str += "0")
                  ;
              }
            }
          }
        }
        return n.s < 0 && c0 ? "-" + str : str;
      }
      function maxOrMin(args, n) {
        var k, y, i = 1, x = new BigNumber(args[0]);
        for (;i < args.length; i++) {
          y = new BigNumber(args[i]);
          if (!y.s || (k = compare(x, y)) === n || k === 0 && x.s === n) {
            x = y;
          }
        }
        return x;
      }
      function normalise(n, c, e) {
        var i = 1, j = c.length;
        for (;!c[--j]; c.pop())
          ;
        for (j = c[0];j >= 10; j /= 10, i++)
          ;
        if ((e = i + e * LOG_BASE - 1) > MAX_EXP) {
          n.c = n.e = null;
        } else if (e < MIN_EXP) {
          n.c = [n.e = 0];
        } else {
          n.e = e;
          n.c = c;
        }
        return n;
      }
      parseNumeric = function() {
        var basePrefix = /^(-?)0([xbo])(?=\w[\w.]*$)/i, dotAfter = /^([^.]+)\.$/, dotBefore = /^\.([^.]+)$/, isInfinityOrNaN = /^-?(Infinity|NaN)$/, whitespaceOrPlus = /^\s*\+(?=[\w.])|^\s+|\s+$/g;
        return function(x, str, isNum, b) {
          var base, s = isNum ? str : str.replace(whitespaceOrPlus, "");
          if (isInfinityOrNaN.test(s)) {
            x.s = isNaN(s) ? null : s < 0 ? -1 : 1;
          } else {
            if (!isNum) {
              s = s.replace(basePrefix, function(m, p1, p2) {
                base = (p2 = p2.toLowerCase()) == "x" ? 16 : p2 == "b" ? 2 : 8;
                return !b || b == base ? p1 : m;
              });
              if (b) {
                base = b;
                s = s.replace(dotAfter, "$1").replace(dotBefore, "0.$1");
              }
              if (str != s)
                return new BigNumber(s, base);
            }
            if (BigNumber.DEBUG) {
              throw Error(bignumberError + "Not a" + (b ? " base " + b : "") + " number: " + str);
            }
            x.s = null;
          }
          x.c = x.e = null;
        };
      }();
      function round(x, sd, rm, r) {
        var d, i, j, k, n, ni, rd, xc = x.c, pows10 = POWS_TEN;
        if (xc) {
          out: {
            for (d = 1, k = xc[0];k >= 10; k /= 10, d++)
              ;
            i = sd - d;
            if (i < 0) {
              i += LOG_BASE;
              j = sd;
              n = xc[ni = 0];
              rd = mathfloor(n / pows10[d - j - 1] % 10);
            } else {
              ni = mathceil((i + 1) / LOG_BASE);
              if (ni >= xc.length) {
                if (r) {
                  for (;xc.length <= ni; xc.push(0))
                    ;
                  n = rd = 0;
                  d = 1;
                  i %= LOG_BASE;
                  j = i - LOG_BASE + 1;
                } else {
                  break out;
                }
              } else {
                n = k = xc[ni];
                for (d = 1;k >= 10; k /= 10, d++)
                  ;
                i %= LOG_BASE;
                j = i - LOG_BASE + d;
                rd = j < 0 ? 0 : mathfloor(n / pows10[d - j - 1] % 10);
              }
            }
            r = r || sd < 0 || xc[ni + 1] != null || (j < 0 ? n : n % pows10[d - j - 1]);
            r = rm < 4 ? (rd || r) && (rm == 0 || rm == (x.s < 0 ? 3 : 2)) : rd > 5 || rd == 5 && (rm == 4 || r || rm == 6 && (i > 0 ? j > 0 ? n / pows10[d - j] : 0 : xc[ni - 1]) % 10 & 1 || rm == (x.s < 0 ? 8 : 7));
            if (sd < 1 || !xc[0]) {
              xc.length = 0;
              if (r) {
                sd -= x.e + 1;
                xc[0] = pows10[(LOG_BASE - sd % LOG_BASE) % LOG_BASE];
                x.e = -sd || 0;
              } else {
                xc[0] = x.e = 0;
              }
              return x;
            }
            if (i == 0) {
              xc.length = ni;
              k = 1;
              ni--;
            } else {
              xc.length = ni + 1;
              k = pows10[LOG_BASE - i];
              xc[ni] = j > 0 ? mathfloor(n / pows10[d - j] % pows10[j]) * k : 0;
            }
            if (r) {
              for (;; ) {
                if (ni == 0) {
                  for (i = 1, j = xc[0];j >= 10; j /= 10, i++)
                    ;
                  j = xc[0] += k;
                  for (k = 1;j >= 10; j /= 10, k++)
                    ;
                  if (i != k) {
                    x.e++;
                    if (xc[0] == BASE)
                      xc[0] = 1;
                  }
                  break;
                } else {
                  xc[ni] += k;
                  if (xc[ni] != BASE)
                    break;
                  xc[ni--] = 0;
                  k = 1;
                }
              }
            }
            for (i = xc.length;xc[--i] === 0; xc.pop())
              ;
          }
          if (x.e > MAX_EXP) {
            x.c = x.e = null;
          } else if (x.e < MIN_EXP) {
            x.c = [x.e = 0];
          }
        }
        return x;
      }
      function valueOf(n) {
        var str, e = n.e;
        if (e === null)
          return n.toString();
        str = coeffToString(n.c);
        str = e <= TO_EXP_NEG || e >= TO_EXP_POS ? toExponential(str, e) : toFixedPoint(str, e, "0");
        return n.s < 0 ? "-" + str : str;
      }
      P.absoluteValue = P.abs = function() {
        var x = new BigNumber(this);
        if (x.s < 0)
          x.s = 1;
        return x;
      };
      P.comparedTo = function(y, b) {
        return compare(this, new BigNumber(y, b));
      };
      P.decimalPlaces = P.dp = function(dp, rm) {
        var c, n, v, x = this;
        if (dp != null) {
          intCheck(dp, 0, MAX);
          if (rm == null)
            rm = ROUNDING_MODE;
          else
            intCheck(rm, 0, 8);
          return round(new BigNumber(x), dp + x.e + 1, rm);
        }
        if (!(c = x.c))
          return null;
        n = ((v = c.length - 1) - bitFloor(this.e / LOG_BASE)) * LOG_BASE;
        if (v = c[v])
          for (;v % 10 == 0; v /= 10, n--)
            ;
        if (n < 0)
          n = 0;
        return n;
      };
      P.dividedBy = P.div = function(y, b) {
        return div(this, new BigNumber(y, b), DECIMAL_PLACES, ROUNDING_MODE);
      };
      P.dividedToIntegerBy = P.idiv = function(y, b) {
        return div(this, new BigNumber(y, b), 0, 1);
      };
      P.exponentiatedBy = P.pow = function(n, m) {
        var half, isModExp, i, k, more, nIsBig, nIsNeg, nIsOdd, y, x = this;
        n = new BigNumber(n);
        if (n.c && !n.isInteger()) {
          throw Error(bignumberError + "Exponent not an integer: " + valueOf(n));
        }
        if (m != null)
          m = new BigNumber(m);
        nIsBig = n.e > 14;
        if (!x.c || !x.c[0] || x.c[0] == 1 && !x.e && x.c.length == 1 || !n.c || !n.c[0]) {
          y = new BigNumber(Math.pow(+valueOf(x), nIsBig ? n.s * (2 - isOdd(n)) : +valueOf(n)));
          return m ? y.mod(m) : y;
        }
        nIsNeg = n.s < 0;
        if (m) {
          if (m.c ? !m.c[0] : !m.s)
            return new BigNumber(NaN);
          isModExp = !nIsNeg && x.isInteger() && m.isInteger();
          if (isModExp)
            x = x.mod(m);
        } else if (n.e > 9 && (x.e > 0 || x.e < -1 || (x.e == 0 ? x.c[0] > 1 || nIsBig && x.c[1] >= 240000000 : x.c[0] < 80000000000000 || nIsBig && x.c[0] <= 99999750000000))) {
          k = x.s < 0 && isOdd(n) ? -0 : 0;
          if (x.e > -1)
            k = 1 / k;
          return new BigNumber(nIsNeg ? 1 / k : k);
        } else if (POW_PRECISION) {
          k = mathceil(POW_PRECISION / LOG_BASE + 2);
        }
        if (nIsBig) {
          half = new BigNumber(0.5);
          if (nIsNeg)
            n.s = 1;
          nIsOdd = isOdd(n);
        } else {
          i = Math.abs(+valueOf(n));
          nIsOdd = i % 2;
        }
        y = new BigNumber(ONE);
        for (;; ) {
          if (nIsOdd) {
            y = y.times(x);
            if (!y.c)
              break;
            if (k) {
              if (y.c.length > k)
                y.c.length = k;
            } else if (isModExp) {
              y = y.mod(m);
            }
          }
          if (i) {
            i = mathfloor(i / 2);
            if (i === 0)
              break;
            nIsOdd = i % 2;
          } else {
            n = n.times(half);
            round(n, n.e + 1, 1);
            if (n.e > 14) {
              nIsOdd = isOdd(n);
            } else {
              i = +valueOf(n);
              if (i === 0)
                break;
              nIsOdd = i % 2;
            }
          }
          x = x.times(x);
          if (k) {
            if (x.c && x.c.length > k)
              x.c.length = k;
          } else if (isModExp) {
            x = x.mod(m);
          }
        }
        if (isModExp)
          return y;
        if (nIsNeg)
          y = ONE.div(y);
        return m ? y.mod(m) : k ? round(y, POW_PRECISION, ROUNDING_MODE, more) : y;
      };
      P.integerValue = function(rm) {
        var n = new BigNumber(this);
        if (rm == null)
          rm = ROUNDING_MODE;
        else
          intCheck(rm, 0, 8);
        return round(n, n.e + 1, rm);
      };
      P.isEqualTo = P.eq = function(y, b) {
        return compare(this, new BigNumber(y, b)) === 0;
      };
      P.isFinite = function() {
        return !!this.c;
      };
      P.isGreaterThan = P.gt = function(y, b) {
        return compare(this, new BigNumber(y, b)) > 0;
      };
      P.isGreaterThanOrEqualTo = P.gte = function(y, b) {
        return (b = compare(this, new BigNumber(y, b))) === 1 || b === 0;
      };
      P.isInteger = function() {
        return !!this.c && bitFloor(this.e / LOG_BASE) > this.c.length - 2;
      };
      P.isLessThan = P.lt = function(y, b) {
        return compare(this, new BigNumber(y, b)) < 0;
      };
      P.isLessThanOrEqualTo = P.lte = function(y, b) {
        return (b = compare(this, new BigNumber(y, b))) === -1 || b === 0;
      };
      P.isNaN = function() {
        return !this.s;
      };
      P.isNegative = function() {
        return this.s < 0;
      };
      P.isPositive = function() {
        return this.s > 0;
      };
      P.isZero = function() {
        return !!this.c && this.c[0] == 0;
      };
      P.minus = function(y, b) {
        var i, j, t, xLTy, x = this, a = x.s;
        y = new BigNumber(y, b);
        b = y.s;
        if (!a || !b)
          return new BigNumber(NaN);
        if (a != b) {
          y.s = -b;
          return x.plus(y);
        }
        var xe = x.e / LOG_BASE, ye = y.e / LOG_BASE, xc = x.c, yc = y.c;
        if (!xe || !ye) {
          if (!xc || !yc)
            return xc ? (y.s = -b, y) : new BigNumber(yc ? x : NaN);
          if (!xc[0] || !yc[0]) {
            return yc[0] ? (y.s = -b, y) : new BigNumber(xc[0] ? x : ROUNDING_MODE == 3 ? -0 : 0);
          }
        }
        xe = bitFloor(xe);
        ye = bitFloor(ye);
        xc = xc.slice();
        if (a = xe - ye) {
          if (xLTy = a < 0) {
            a = -a;
            t = xc;
          } else {
            ye = xe;
            t = yc;
          }
          t.reverse();
          for (b = a;b--; t.push(0))
            ;
          t.reverse();
        } else {
          j = (xLTy = (a = xc.length) < (b = yc.length)) ? a : b;
          for (a = b = 0;b < j; b++) {
            if (xc[b] != yc[b]) {
              xLTy = xc[b] < yc[b];
              break;
            }
          }
        }
        if (xLTy) {
          t = xc;
          xc = yc;
          yc = t;
          y.s = -y.s;
        }
        b = (j = yc.length) - (i = xc.length);
        if (b > 0)
          for (;b--; xc[i++] = 0)
            ;
        b = BASE - 1;
        for (;j > a; ) {
          if (xc[--j] < yc[j]) {
            for (i = j;i && !xc[--i]; xc[i] = b)
              ;
            --xc[i];
            xc[j] += BASE;
          }
          xc[j] -= yc[j];
        }
        for (;xc[0] == 0; xc.splice(0, 1), --ye)
          ;
        if (!xc[0]) {
          y.s = ROUNDING_MODE == 3 ? -1 : 1;
          y.c = [y.e = 0];
          return y;
        }
        return normalise(y, xc, ye);
      };
      P.modulo = P.mod = function(y, b) {
        var q, s, x = this;
        y = new BigNumber(y, b);
        if (!x.c || !y.s || y.c && !y.c[0]) {
          return new BigNumber(NaN);
        } else if (!y.c || x.c && !x.c[0]) {
          return new BigNumber(x);
        }
        if (MODULO_MODE == 9) {
          s = y.s;
          y.s = 1;
          q = div(x, y, 0, 3);
          y.s = s;
          q.s *= s;
        } else {
          q = div(x, y, 0, MODULO_MODE);
        }
        y = x.minus(q.times(y));
        if (!y.c[0] && MODULO_MODE == 1)
          y.s = x.s;
        return y;
      };
      P.multipliedBy = P.times = function(y, b) {
        var c, e, i, j, k, m, xcL, xlo, xhi, ycL, ylo, yhi, zc, base, sqrtBase, x = this, xc = x.c, yc = (y = new BigNumber(y, b)).c;
        if (!xc || !yc || !xc[0] || !yc[0]) {
          if (!x.s || !y.s || xc && !xc[0] && !yc || yc && !yc[0] && !xc) {
            y.c = y.e = y.s = null;
          } else {
            y.s *= x.s;
            if (!xc || !yc) {
              y.c = y.e = null;
            } else {
              y.c = [0];
              y.e = 0;
            }
          }
          return y;
        }
        e = bitFloor(x.e / LOG_BASE) + bitFloor(y.e / LOG_BASE);
        y.s *= x.s;
        xcL = xc.length;
        ycL = yc.length;
        if (xcL < ycL) {
          zc = xc;
          xc = yc;
          yc = zc;
          i = xcL;
          xcL = ycL;
          ycL = i;
        }
        for (i = xcL + ycL, zc = [];i--; zc.push(0))
          ;
        base = BASE;
        sqrtBase = SQRT_BASE;
        for (i = ycL;--i >= 0; ) {
          c = 0;
          ylo = yc[i] % sqrtBase;
          yhi = yc[i] / sqrtBase | 0;
          for (k = xcL, j = i + k;j > i; ) {
            xlo = xc[--k] % sqrtBase;
            xhi = xc[k] / sqrtBase | 0;
            m = yhi * xlo + xhi * ylo;
            xlo = ylo * xlo + m % sqrtBase * sqrtBase + zc[j] + c;
            c = (xlo / base | 0) + (m / sqrtBase | 0) + yhi * xhi;
            zc[j--] = xlo % base;
          }
          zc[j] = c;
        }
        if (c) {
          ++e;
        } else {
          zc.splice(0, 1);
        }
        return normalise(y, zc, e);
      };
      P.negated = function() {
        var x = new BigNumber(this);
        x.s = -x.s || null;
        return x;
      };
      P.plus = function(y, b) {
        var t, x = this, a = x.s;
        y = new BigNumber(y, b);
        b = y.s;
        if (!a || !b)
          return new BigNumber(NaN);
        if (a != b) {
          y.s = -b;
          return x.minus(y);
        }
        var xe = x.e / LOG_BASE, ye = y.e / LOG_BASE, xc = x.c, yc = y.c;
        if (!xe || !ye) {
          if (!xc || !yc)
            return new BigNumber(a / 0);
          if (!xc[0] || !yc[0])
            return yc[0] ? y : new BigNumber(xc[0] ? x : a * 0);
        }
        xe = bitFloor(xe);
        ye = bitFloor(ye);
        xc = xc.slice();
        if (a = xe - ye) {
          if (a > 0) {
            ye = xe;
            t = yc;
          } else {
            a = -a;
            t = xc;
          }
          t.reverse();
          for (;a--; t.push(0))
            ;
          t.reverse();
        }
        a = xc.length;
        b = yc.length;
        if (a - b < 0) {
          t = yc;
          yc = xc;
          xc = t;
          b = a;
        }
        for (a = 0;b; ) {
          a = (xc[--b] = xc[b] + yc[b] + a) / BASE | 0;
          xc[b] = BASE === xc[b] ? 0 : xc[b] % BASE;
        }
        if (a) {
          xc = [a].concat(xc);
          ++ye;
        }
        return normalise(y, xc, ye);
      };
      P.precision = P.sd = function(sd, rm) {
        var c, n, v, x = this;
        if (sd != null && sd !== !!sd) {
          intCheck(sd, 1, MAX);
          if (rm == null)
            rm = ROUNDING_MODE;
          else
            intCheck(rm, 0, 8);
          return round(new BigNumber(x), sd, rm);
        }
        if (!(c = x.c))
          return null;
        v = c.length - 1;
        n = v * LOG_BASE + 1;
        if (v = c[v]) {
          for (;v % 10 == 0; v /= 10, n--)
            ;
          for (v = c[0];v >= 10; v /= 10, n++)
            ;
        }
        if (sd && x.e + 1 > n)
          n = x.e + 1;
        return n;
      };
      P.shiftedBy = function(k) {
        intCheck(k, -MAX_SAFE_INTEGER, MAX_SAFE_INTEGER);
        return this.times("1e" + k);
      };
      P.squareRoot = P.sqrt = function() {
        var m, n, r, rep, t, x = this, { c, s, e } = x, dp = DECIMAL_PLACES + 4, half = new BigNumber("0.5");
        if (s !== 1 || !c || !c[0]) {
          return new BigNumber(!s || s < 0 && (!c || c[0]) ? NaN : c ? x : 1 / 0);
        }
        s = Math.sqrt(+valueOf(x));
        if (s == 0 || s == 1 / 0) {
          n = coeffToString(c);
          if ((n.length + e) % 2 == 0)
            n += "0";
          s = Math.sqrt(+n);
          e = bitFloor((e + 1) / 2) - (e < 0 || e % 2);
          if (s == 1 / 0) {
            n = "5e" + e;
          } else {
            n = s.toExponential();
            n = n.slice(0, n.indexOf("e") + 1) + e;
          }
          r = new BigNumber(n);
        } else {
          r = new BigNumber(s + "");
        }
        if (r.c[0]) {
          e = r.e;
          s = e + dp;
          if (s < 3)
            s = 0;
          for (;; ) {
            t = r;
            r = half.times(t.plus(div(x, t, dp, 1)));
            if (coeffToString(t.c).slice(0, s) === (n = coeffToString(r.c)).slice(0, s)) {
              if (r.e < e)
                --s;
              n = n.slice(s - 3, s + 1);
              if (n == "9999" || !rep && n == "4999") {
                if (!rep) {
                  round(t, t.e + DECIMAL_PLACES + 2, 0);
                  if (t.times(t).eq(x)) {
                    r = t;
                    break;
                  }
                }
                dp += 4;
                s += 4;
                rep = 1;
              } else {
                if (!+n || !+n.slice(1) && n.charAt(0) == "5") {
                  round(r, r.e + DECIMAL_PLACES + 2, 1);
                  m = !r.times(r).eq(x);
                }
                break;
              }
            }
          }
        }
        return round(r, r.e + DECIMAL_PLACES + 1, ROUNDING_MODE, m);
      };
      P.toExponential = function(dp, rm) {
        if (dp != null) {
          intCheck(dp, 0, MAX);
          dp++;
        }
        return format(this, dp, rm, 1);
      };
      P.toFixed = function(dp, rm) {
        if (dp != null) {
          intCheck(dp, 0, MAX);
          dp = dp + this.e + 1;
        }
        return format(this, dp, rm);
      };
      P.toFormat = function(dp, rm, format) {
        var str, x = this;
        if (format == null) {
          if (dp != null && rm && typeof rm == "object") {
            format = rm;
            rm = null;
          } else if (dp && typeof dp == "object") {
            format = dp;
            dp = rm = null;
          } else {
            format = FORMAT;
          }
        } else if (typeof format != "object") {
          throw Error(bignumberError + "Argument not an object: " + format);
        }
        str = x.toFixed(dp, rm);
        if (x.c) {
          var i, arr = str.split("."), g1 = +format.groupSize, g2 = +format.secondaryGroupSize, groupSeparator = format.groupSeparator || "", intPart = arr[0], fractionPart = arr[1], isNeg = x.s < 0, intDigits = isNeg ? intPart.slice(1) : intPart, len = intDigits.length;
          if (g2) {
            i = g1;
            g1 = g2;
            g2 = i;
            len -= i;
          }
          if (g1 > 0 && len > 0) {
            i = len % g1 || g1;
            intPart = intDigits.substr(0, i);
            for (;i < len; i += g1)
              intPart += groupSeparator + intDigits.substr(i, g1);
            if (g2 > 0)
              intPart += groupSeparator + intDigits.slice(i);
            if (isNeg)
              intPart = "-" + intPart;
          }
          str = fractionPart ? intPart + (format.decimalSeparator || "") + ((g2 = +format.fractionGroupSize) ? fractionPart.replace(new RegExp("\\d{" + g2 + "}\\B", "g"), "$&" + (format.fractionGroupSeparator || "")) : fractionPart) : intPart;
        }
        return (format.prefix || "") + str + (format.suffix || "");
      };
      P.toFraction = function(md) {
        var d, d0, d1, d2, e, exp, n, n0, n1, q, r, s, x = this, xc = x.c;
        if (md != null) {
          n = new BigNumber(md);
          if (!n.isInteger() && (n.c || n.s !== 1) || n.lt(ONE)) {
            throw Error(bignumberError + "Argument " + (n.isInteger() ? "out of range: " : "not an integer: ") + valueOf(n));
          }
        }
        if (!xc)
          return new BigNumber(x);
        d = new BigNumber(ONE);
        n1 = d0 = new BigNumber(ONE);
        d1 = n0 = new BigNumber(ONE);
        s = coeffToString(xc);
        e = d.e = s.length - x.e - 1;
        d.c[0] = POWS_TEN[(exp = e % LOG_BASE) < 0 ? LOG_BASE + exp : exp];
        md = !md || n.comparedTo(d) > 0 ? e > 0 ? d : n1 : n;
        exp = MAX_EXP;
        MAX_EXP = 1 / 0;
        n = new BigNumber(s);
        n0.c[0] = 0;
        for (;; ) {
          q = div(n, d, 0, 1);
          d2 = d0.plus(q.times(d1));
          if (d2.comparedTo(md) == 1)
            break;
          d0 = d1;
          d1 = d2;
          n1 = n0.plus(q.times(d2 = n1));
          n0 = d2;
          d = n.minus(q.times(d2 = d));
          n = d2;
        }
        d2 = div(md.minus(d0), d1, 0, 1);
        n0 = n0.plus(d2.times(n1));
        d0 = d0.plus(d2.times(d1));
        n0.s = n1.s = x.s;
        e = e * 2;
        r = div(n1, d1, e, ROUNDING_MODE).minus(x).abs().comparedTo(div(n0, d0, e, ROUNDING_MODE).minus(x).abs()) < 1 ? [n1, d1] : [n0, d0];
        MAX_EXP = exp;
        return r;
      };
      P.toNumber = function() {
        return +valueOf(this);
      };
      P.toPrecision = function(sd, rm) {
        if (sd != null)
          intCheck(sd, 1, MAX);
        return format(this, sd, rm, 2);
      };
      P.toString = function(b) {
        var str, n = this, s = n.s, e = n.e;
        if (e === null) {
          if (s) {
            str = "Infinity";
            if (s < 0)
              str = "-" + str;
          } else {
            str = "NaN";
          }
        } else {
          if (b == null) {
            str = e <= TO_EXP_NEG || e >= TO_EXP_POS ? toExponential(coeffToString(n.c), e) : toFixedPoint(coeffToString(n.c), e, "0");
          } else if (b === 10 && alphabetHasNormalDecimalDigits) {
            n = round(new BigNumber(n), DECIMAL_PLACES + e + 1, ROUNDING_MODE);
            str = toFixedPoint(coeffToString(n.c), n.e, "0");
          } else {
            intCheck(b, 2, ALPHABET.length, "Base");
            str = convertBase(toFixedPoint(coeffToString(n.c), e, "0"), 10, b, s, true);
          }
          if (s < 0 && n.c[0])
            str = "-" + str;
        }
        return str;
      };
      P.valueOf = P.toJSON = function() {
        return valueOf(this);
      };
      P._isBigNumber = true;
      if (configObject != null)
        BigNumber.set(configObject);
      return BigNumber;
    }
    function bitFloor(n) {
      var i = n | 0;
      return n > 0 || n === i ? i : i - 1;
    }
    function coeffToString(a) {
      var s, z, i = 1, j = a.length, r = a[0] + "";
      for (;i < j; ) {
        s = a[i++] + "";
        z = LOG_BASE - s.length;
        for (;z--; s = "0" + s)
          ;
        r += s;
      }
      for (j = r.length;r.charCodeAt(--j) === 48; )
        ;
      return r.slice(0, j + 1 || 1);
    }
    function compare(x, y) {
      var a, b, xc = x.c, yc = y.c, i = x.s, j = y.s, k = x.e, l = y.e;
      if (!i || !j)
        return null;
      a = xc && !xc[0];
      b = yc && !yc[0];
      if (a || b)
        return a ? b ? 0 : -j : i;
      if (i != j)
        return i;
      a = i < 0;
      b = k == l;
      if (!xc || !yc)
        return b ? 0 : !xc ^ a ? 1 : -1;
      if (!b)
        return k > l ^ a ? 1 : -1;
      j = (k = xc.length) < (l = yc.length) ? k : l;
      for (i = 0;i < j; i++)
        if (xc[i] != yc[i])
          return xc[i] > yc[i] ^ a ? 1 : -1;
      return k == l ? 0 : k > l ^ a ? 1 : -1;
    }
    function intCheck(n, min, max, name) {
      if (n < min || n > max || n !== mathfloor(n)) {
        throw Error(bignumberError + (name || "Argument") + (typeof n == "number" ? n < min || n > max ? " out of range: " : " not an integer: " : " not a primitive number: ") + String(n));
      }
    }
    function isOdd(n) {
      var k = n.c.length - 1;
      return bitFloor(n.e / LOG_BASE) == k && n.c[k] % 2 != 0;
    }
    function toExponential(str, e) {
      return (str.length > 1 ? str.charAt(0) + "." + str.slice(1) : str) + (e < 0 ? "e" : "e+") + e;
    }
    function toFixedPoint(str, e, z) {
      var len, zs;
      if (e < 0) {
        for (zs = z + ".";++e; zs += z)
          ;
        str = zs + str;
      } else {
        len = str.length;
        if (++e > len) {
          for (zs = z, e -= len;--e; zs += z)
            ;
          str += zs;
        } else if (e < len) {
          str = str.slice(0, e) + "." + str.slice(e);
        }
      }
      return str;
    }
    BigNumber = clone();
    BigNumber["default"] = BigNumber.BigNumber = BigNumber;
    if (typeof define == "function" && define.amd) {
      define(function() {
        return BigNumber;
      });
    } else if (typeof module != "undefined" && module.exports) {
      module.exports = BigNumber;
    } else {
      if (!globalObject) {
        globalObject = typeof self != "undefined" && self ? self : window;
      }
      globalObject.BigNumber = BigNumber;
    }
  })(exports);
});

// node_modules/.cache/farol-verified/entry.cjs
var require_entry = __commonJS(function(exports, module) {
  var BigNumber = require_bignumber();
  BigNumber.config({ MODULO_MODE: BigNumber.EUCLID });
  var _dafny = function() {
    let $module = {};
    $module.areEqual = function(a, b) {
      if (typeof a === "string" && b instanceof _dafny.Seq) {
        return b.equals(a);
      } else if (typeof a === "number" && BigNumber.isBigNumber(b)) {
        return b.isEqualTo(a);
      } else if (typeof a !== "object" || a === null || b === null) {
        return a === b;
      } else if (BigNumber.isBigNumber(a)) {
        return a.isEqualTo(b);
      } else if (a._tname !== undefined || Array.isArray(a) && a.constructor.name == "Array") {
        return a === b;
      } else {
        return a.equals(b);
      }
    };
    $module.toString = function(a) {
      if (a === null) {
        return "null";
      } else if (typeof a === "number") {
        return a.toFixed();
      } else if (BigNumber.isBigNumber(a)) {
        return a.toFixed();
      } else if (a._tname !== undefined) {
        return a._tname;
      } else {
        return a.toString();
      }
    };
    $module.escapeCharacter = function(cp) {
      let s = String.fromCodePoint(cp.value);
      switch (s) {
        case `
`:
          return "\\n";
        case "\r":
          return "\\r";
        case "\t":
          return "\\t";
        case "\x00":
          return "\\0";
        case "'":
          return "\\'";
        case '"':
          return "\\\"";
        case "\\":
          return "\\\\";
        default:
          return s;
      }
    };
    $module.NewObject = function() {
      return { _tname: "object" };
    };
    $module.InstanceOfTrait = function(obj, trait) {
      return obj._parentTraits !== undefined && obj._parentTraits().includes(trait);
    };
    $module.Rtd_bool = class {
      static get Default() {
        return false;
      }
    };
    $module.Rtd_char = class {
      static get Default() {
        return "D";
      }
    };
    $module.Rtd_codepoint = class {
      static get Default() {
        return new _dafny.CodePoint("D".codePointAt(0));
      }
    };
    $module.Rtd_int = class {
      static get Default() {
        return BigNumber(0);
      }
    };
    $module.Rtd_number = class {
      static get Default() {
        return 0;
      }
    };
    $module.Rtd_ref = class {
      static get Default() {
        return null;
      }
    };
    $module.Rtd_array = class {
      static get Default() {
        return [];
      }
    };
    $module.ZERO = new BigNumber(0);
    $module.ONE = new BigNumber(1);
    $module.NUMBER_LIMIT = new BigNumber(32).multipliedBy(281474976710656);
    $module.Tuple = class Tuple extends Array {
      constructor(...elems) {
        super(...elems);
      }
      toString() {
        return "(" + arrayElementsToString(this) + ")";
      }
      equals(other) {
        if (this === other) {
          return true;
        }
        for (let i = 0;i < this.length; i++) {
          if (!_dafny.areEqual(this[i], other[i])) {
            return false;
          }
        }
        return true;
      }
      static Default(...values) {
        return Tuple.of(...values);
      }
      static Rtd(...rtdArgs) {
        return {
          Default: Tuple.from(rtdArgs, (rtd) => rtd.Default)
        };
      }
    };
    $module.Set = class Set extends Array {
      constructor() {
        super();
      }
      static get Default() {
        return Set.Empty;
      }
      toString() {
        return "{" + arrayElementsToString(this) + "}";
      }
      static get Empty() {
        if (this._empty === undefined) {
          this._empty = new Set;
        }
        return this._empty;
      }
      static fromElements(...elmts) {
        let s = new Set;
        for (let k of elmts) {
          s.add(k);
        }
        return s;
      }
      contains(k) {
        for (let i = 0;i < this.length; i++) {
          if (_dafny.areEqual(this[i], k)) {
            return true;
          }
        }
        return false;
      }
      add(k) {
        if (!this.contains(k)) {
          this.push(k);
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.length !== other.length) {
          return false;
        }
        for (let e of this) {
          if (!other.contains(e)) {
            return false;
          }
        }
        return true;
      }
      get Elements() {
        return this;
      }
      Union(that) {
        if (this.length === 0) {
          return that;
        } else if (that.length === 0) {
          return this;
        } else {
          let s = Set.of(...this);
          for (let k of that) {
            s.add(k);
          }
          return s;
        }
      }
      Intersect(that) {
        if (this.length === 0) {
          return this;
        } else if (that.length === 0) {
          return that;
        } else {
          let s = new Set;
          for (let k of this) {
            if (that.contains(k)) {
              s.push(k);
            }
          }
          return s;
        }
      }
      Difference(that) {
        if (this.length == 0 || that.length == 0) {
          return this;
        } else {
          let s = new Set;
          for (let k of this) {
            if (!that.contains(k)) {
              s.push(k);
            }
          }
          return s;
        }
      }
      IsDisjointFrom(that) {
        for (let k of this) {
          if (that.contains(k)) {
            return false;
          }
        }
        return true;
      }
      IsSubsetOf(that) {
        if (that.length < this.length) {
          return false;
        }
        for (let k of this) {
          if (!that.contains(k)) {
            return false;
          }
        }
        return true;
      }
      IsProperSubsetOf(that) {
        if (that.length <= this.length) {
          return false;
        }
        for (let k of this) {
          if (!that.contains(k)) {
            return false;
          }
        }
        return true;
      }
      get AllSubsets() {
        return this.AllSubsets_();
      }
      *AllSubsets_() {
        let elmts = Array.of(...this);
        let n = elmts.length;
        let which = new Array(n);
        which.fill(false);
        let a = [];
        while (true) {
          yield Set.of(...a);
          let i = 0;
          for (;i < n && which[i]; i++) {
            which[i] = false;
            for (let j = 0;j < a.length; j++) {
              if (_dafny.areEqual(a[j], elmts[i])) {
                a[j] = a[-1];
                a.pop();
                break;
              }
            }
          }
          if (i === n) {
            break;
          }
          which[i] = true;
          a.push(elmts[i]);
        }
      }
    };
    $module.MultiSet = class MultiSet extends Array {
      constructor() {
        super();
      }
      static get Default() {
        return MultiSet.Empty;
      }
      toString() {
        let s = "multiset{";
        let sep = "";
        for (let e of this) {
          let [k, n] = e;
          let ks = _dafny.toString(k);
          while (!n.isZero()) {
            n = n.minus(1);
            s += sep + ks;
            sep = ", ";
          }
        }
        s += "}";
        return s;
      }
      static get Empty() {
        if (this._empty === undefined) {
          this._empty = new MultiSet;
        }
        return this._empty;
      }
      static fromElements(...elmts) {
        let s = new MultiSet;
        for (let e of elmts) {
          s.add(e, _dafny.ONE);
        }
        return s;
      }
      static FromArray(arr) {
        let s = new MultiSet;
        for (let e of arr) {
          s.add(e, _dafny.ONE);
        }
        return s;
      }
      cardinality() {
        let c = _dafny.ZERO;
        for (let e of this) {
          let [k, n] = e;
          c = c.plus(n);
        }
        return c;
      }
      clone() {
        let s = new MultiSet;
        for (let e of this) {
          let [k, n] = e;
          s.push([k, n]);
        }
        return s;
      }
      findIndex(k) {
        for (let i = 0;i < this.length; i++) {
          if (_dafny.areEqual(this[i][0], k)) {
            return i;
          }
        }
        return this.length;
      }
      get(k) {
        let i = this.findIndex(k);
        if (i === this.length) {
          return _dafny.ZERO;
        } else {
          return this[i][1];
        }
      }
      contains(k) {
        return !this.get(k).isZero();
      }
      add(k, n) {
        let i = this.findIndex(k);
        if (i === this.length) {
          this.push([k, n]);
        } else {
          let m = this[i][1];
          this[i] = [k, m.plus(n)];
        }
      }
      update(k, n) {
        let i = this.findIndex(k);
        if (i < this.length && this[i][1].isEqualTo(n)) {
          return this;
        } else if (i === this.length && n.isZero()) {
          return this;
        } else if (i === this.length) {
          let m = this.slice();
          m.push([k, n]);
          return m;
        } else {
          let m = this.slice();
          m[i] = [k, n];
          return m;
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        }
        for (let e of this) {
          let [k, n] = e;
          let m = other.get(k);
          if (!n.isEqualTo(m)) {
            return false;
          }
        }
        return this.cardinality().isEqualTo(other.cardinality());
      }
      get Elements() {
        return this.Elements_();
      }
      *Elements_() {
        for (let i = 0;i < this.length; i++) {
          let [k, n] = this[i];
          while (!n.isZero()) {
            yield k;
            n = n.minus(1);
          }
        }
      }
      get UniqueElements() {
        return this.UniqueElements_();
      }
      *UniqueElements_() {
        for (let e of this) {
          let [k, n] = e;
          if (!n.isZero()) {
            yield k;
          }
        }
      }
      Union(that) {
        if (this.length === 0) {
          return that;
        } else if (that.length === 0) {
          return this;
        } else {
          let s = this.clone();
          for (let e of that) {
            let [k, n] = e;
            s.add(k, n);
          }
          return s;
        }
      }
      Intersect(that) {
        if (this.length === 0) {
          return this;
        } else if (that.length === 0) {
          return that;
        } else {
          let s = new MultiSet;
          for (let e of this) {
            let [k, n] = e;
            let m = that.get(k);
            if (!m.isZero()) {
              s.push([k, m.isLessThan(n) ? m : n]);
            }
          }
          return s;
        }
      }
      Difference(that) {
        if (this.length === 0 || that.length === 0) {
          return this;
        } else {
          let s = new MultiSet;
          for (let e of this) {
            let [k, n] = e;
            let d = n.minus(that.get(k));
            if (d.isGreaterThan(0)) {
              s.push([k, d]);
            }
          }
          return s;
        }
      }
      IsDisjointFrom(that) {
        let intersection = this.Intersect(that);
        return intersection.cardinality().isZero();
      }
      IsSubsetOf(that) {
        for (let e of this) {
          let [k, n] = e;
          let m = that.get(k);
          if (!n.isLessThanOrEqualTo(m)) {
            return false;
          }
        }
        return true;
      }
      IsProperSubsetOf(that) {
        return this.IsSubsetOf(that) && this.cardinality().isLessThan(that.cardinality());
      }
    };
    $module.CodePoint = class CodePoint {
      constructor(value) {
        this.value = value;
      }
      equals(other) {
        if (this === other) {
          return true;
        }
        return this.value === other.value;
      }
      isLessThan(other) {
        return this.value < other.value;
      }
      isLessThanOrEqual(other) {
        return this.value <= other.value;
      }
      toString() {
        return "'" + $module.escapeCharacter(this) + "'";
      }
      static isCodePoint(i) {
        return _dafny.ZERO.isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(55296)) || new BigNumber(57344).isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(1114112));
      }
    };
    $module.Seq = class Seq extends Array {
      constructor(...elems) {
        super(...elems);
      }
      static get Default() {
        return Seq.of();
      }
      static Create(n, init) {
        return Seq.from({ length: n }, (_, i) => init(new BigNumber(i)));
      }
      static UnicodeFromString(s) {
        return new Seq(...[...s].map((c) => new _dafny.CodePoint(c.codePointAt(0))));
      }
      toString() {
        return "[" + arrayElementsToString(this) + "]";
      }
      toVerbatimString(asLiteral) {
        if (asLiteral) {
          return '"' + this.map((c) => _dafny.escapeCharacter(c)).join("") + '"';
        } else {
          return this.map((c) => String.fromCodePoint(c.value)).join("");
        }
      }
      static update(s, i, v) {
        if (typeof s === "string") {
          let p = s.slice(0, i);
          let q = s.slice(i.toNumber() + 1);
          return p.concat(v, q);
        } else {
          let t = s.slice();
          t[i] = v;
          return t;
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.length !== other.length) {
          return false;
        }
        for (let i = 0;i < this.length; i++) {
          if (!_dafny.areEqual(this[i], other[i])) {
            return false;
          }
        }
        return true;
      }
      static contains(s, k) {
        if (typeof s === "string") {
          return s.includes(k);
        } else {
          for (let x of s) {
            if (_dafny.areEqual(x, k)) {
              return true;
            }
          }
          return false;
        }
      }
      get Elements() {
        return this;
      }
      get UniqueElements() {
        return _dafny.Set.fromElements(...this);
      }
      static Concat(a, b) {
        if (typeof a === "string" || typeof b === "string") {
          if (typeof a !== "string") {
            a = a.join("");
          }
          if (typeof b !== "string") {
            b = b.join("");
          }
          return a + b;
        } else {
          let r = Seq.of(...a);
          r.push(...b);
          return r;
        }
      }
      static JoinIfPossible(x) {
        try {
          return x.join("");
        } catch (_error) {
          return x;
        }
      }
      static IsPrefixOf(a, b) {
        if (b.length < a.length) {
          return false;
        }
        for (let i = 0;i < a.length; i++) {
          if (!_dafny.areEqual(a[i], b[i])) {
            return false;
          }
        }
        return true;
      }
      static IsProperPrefixOf(a, b) {
        if (b.length <= a.length) {
          return false;
        }
        for (let i = 0;i < a.length; i++) {
          if (!_dafny.areEqual(a[i], b[i])) {
            return false;
          }
        }
        return true;
      }
    };
    $module.Map = class Map extends Array {
      constructor() {
        super();
      }
      static get Default() {
        return Map.of();
      }
      toString() {
        return "map[" + this.map((maplet) => _dafny.toString(maplet[0]) + " := " + _dafny.toString(maplet[1])).join(", ") + "]";
      }
      static get Empty() {
        if (this._empty === undefined) {
          this._empty = new Map;
        }
        return this._empty;
      }
      findIndex(k) {
        for (let i = 0;i < this.length; i++) {
          if (_dafny.areEqual(this[i][0], k)) {
            return i;
          }
        }
        return this.length;
      }
      get(k) {
        let i = this.findIndex(k);
        if (i === this.length) {
          return;
        } else {
          return this[i][1];
        }
      }
      contains(k) {
        return this.findIndex(k) < this.length;
      }
      update(k, v) {
        let m = this.slice();
        m.updateUnsafe(k, v);
        return m;
      }
      updateUnsafe(k, v) {
        let m = this;
        let i = m.findIndex(k);
        m[i] = [k, v];
        return m;
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.length !== other.length) {
          return false;
        }
        for (let e of this) {
          let [k, v] = e;
          let w = other.get(k);
          if (w === undefined || !_dafny.areEqual(v, w)) {
            return false;
          }
        }
        return true;
      }
      get Keys() {
        let s = new _dafny.Set;
        for (let e of this) {
          let [k, v] = e;
          s.push(k);
        }
        return s;
      }
      get Values() {
        let s = new _dafny.Set;
        for (let e of this) {
          let [k, v] = e;
          s.add(v);
        }
        return s;
      }
      get Items() {
        let s = new _dafny.Set;
        for (let e of this) {
          let [k, v] = e;
          s.push(_dafny.Tuple.of(k, v));
        }
        return s;
      }
      Merge(that) {
        let m = that.slice();
        for (let e of this) {
          let [k, v] = e;
          let i = m.findIndex(k);
          if (i == m.length) {
            m[i] = [k, v];
          }
        }
        return m;
      }
      Subtract(keys) {
        if (this.length === 0 || keys.length === 0) {
          return this;
        }
        let m = new Map;
        for (let e of this) {
          let [k, v] = e;
          if (!keys.contains(k)) {
            m[m.length] = e;
          }
        }
        return m;
      }
    };
    $module.newArray = function(initValue, ...dims) {
      return { dims, elmts: buildArray(initValue, ...dims) };
    };
    $module.BigOrdinal = class BigOrdinal {
      static get Default() {
        return _dafny.ZERO;
      }
      static IsLimit(ord) {
        return ord.isZero();
      }
      static IsSucc(ord) {
        return ord.isGreaterThan(0);
      }
      static Offset(ord) {
        return ord;
      }
      static IsNat(ord) {
        return true;
      }
    };
    $module.BigRational = class BigRational {
      static get ZERO() {
        if (this._zero === undefined) {
          this._zero = new BigRational(_dafny.ZERO);
        }
        return this._zero;
      }
      constructor(n, d) {
        this.num = n;
        this.den = d === undefined ? _dafny.ONE : d;
      }
      static get Default() {
        return _dafny.BigRational.ZERO;
      }
      toString() {
        if (this.num.isZero() || this.den.isEqualTo(1)) {
          return this.num.toFixed() + ".0";
        }
        let answer = this.dividesAPowerOf10(this.den);
        if (answer !== undefined) {
          let n = this.num.multipliedBy(answer[0]);
          let log10 = answer[1];
          let sign, digits;
          if (this.num.isLessThan(0)) {
            sign = "-";
            digits = n.negated().toFixed();
          } else {
            sign = "";
            digits = n.toFixed();
          }
          if (log10 < digits.length) {
            let digitCount = digits.length - log10;
            return sign + digits.slice(0, digitCount) + "." + digits.slice(digitCount);
          } else {
            return sign + "0." + "0".repeat(log10 - digits.length) + digits;
          }
        } else {
          return "(" + this.num.toFixed() + ".0 / " + this.den.toFixed() + ".0)";
        }
      }
      isPowerOf10(x) {
        if (x.isZero()) {
          return;
        }
        let log10 = 0;
        while (true) {
          if (x.isEqualTo(1)) {
            return log10;
          } else if (x.mod(10).isZero()) {
            log10++;
            x = x.dividedToIntegerBy(10);
          } else {
            return;
          }
        }
      }
      dividesAPowerOf10(i) {
        let factor = _dafny.ONE;
        let log10 = 0;
        if (i.isLessThanOrEqualTo(_dafny.ZERO)) {
          return;
        }
        while (i.mod(10).isZero()) {
          i = i.dividedToIntegerBy(10);
          log10++;
        }
        while (i.mod(5).isZero()) {
          i = i.dividedToIntegerBy(5);
          factor = factor.multipliedBy(2);
          log10++;
        }
        while (i.mod(2).isZero()) {
          i = i.dividedToIntegerBy(2);
          factor = factor.multipliedBy(5);
          log10++;
        }
        if (i.isEqualTo(_dafny.ONE)) {
          return [factor, log10];
        } else {
          return;
        }
      }
      toBigNumber() {
        if (this.num.isZero() || this.den.isEqualTo(1)) {
          return this.num;
        } else if (this.num.isGreaterThan(0)) {
          return this.num.dividedToIntegerBy(this.den);
        } else {
          return this.num.minus(this.den).plus(1).dividedToIntegerBy(this.den);
        }
      }
      isInteger() {
        return this.equals(new _dafny.BigRational(this.toBigNumber(), _dafny.ONE));
      }
      normalize(b) {
        let a = this;
        let aa, bb, dd;
        if (a.num.isZero()) {
          aa = a.num;
          bb = b.num;
          dd = b.den;
        } else if (b.num.isZero()) {
          aa = a.num;
          dd = a.den;
          bb = b.num;
        } else {
          let gcd = BigNumberGcd(a.den, b.den);
          let xx = a.den.dividedToIntegerBy(gcd);
          let yy = b.den.dividedToIntegerBy(gcd);
          aa = a.num.multipliedBy(yy);
          bb = b.num.multipliedBy(xx);
          dd = a.den.multipliedBy(yy);
        }
        return [aa, bb, dd];
      }
      compareTo(that) {
        let asign = this.num.isZero() ? 0 : this.num.isLessThan(0) ? -1 : 1;
        let bsign = that.num.isZero() ? 0 : that.num.isLessThan(0) ? -1 : 1;
        if (asign < 0 && 0 <= bsign) {
          return -1;
        } else if (asign <= 0 && 0 < bsign) {
          return -1;
        } else if (bsign < 0 && 0 <= asign) {
          return 1;
        } else if (bsign <= 0 && 0 < asign) {
          return 1;
        }
        let [aa, bb, dd] = this.normalize(that);
        if (aa.isLessThan(bb)) {
          return -1;
        } else if (aa.isEqualTo(bb)) {
          return 0;
        } else {
          return 1;
        }
      }
      equals(that) {
        return this.compareTo(that) === 0;
      }
      isLessThan(that) {
        return this.compareTo(that) < 0;
      }
      isAtMost(that) {
        return this.compareTo(that) <= 0;
      }
      plus(b) {
        let [aa, bb, dd] = this.normalize(b);
        return new BigRational(aa.plus(bb), dd);
      }
      minus(b) {
        let [aa, bb, dd] = this.normalize(b);
        return new BigRational(aa.minus(bb), dd);
      }
      negated() {
        return new BigRational(this.num.negated(), this.den);
      }
      multipliedBy(b) {
        return new BigRational(this.num.multipliedBy(b.num), this.den.multipliedBy(b.den));
      }
      dividedBy(b) {
        let a = this;
        let bReciprocal;
        if (b.num.isGreaterThan(0)) {
          bReciprocal = new BigRational(b.den, b.num);
        } else {
          bReciprocal = new BigRational(b.den.negated(), b.num.negated());
        }
        return a.multipliedBy(bReciprocal);
      }
    };
    $module.EuclideanDivisionNumber = function(a, b) {
      if (0 <= a) {
        if (0 <= b) {
          return Math.floor(a / b);
        } else {
          return -Math.floor(a / -b);
        }
      } else {
        if (0 <= b) {
          return -Math.floor((-a - 1) / b) - 1;
        } else {
          return Math.floor((-a - 1) / -b) + 1;
        }
      }
    };
    $module.EuclideanDivision = function(a, b) {
      if (a.isGreaterThanOrEqualTo(0)) {
        if (b.isGreaterThanOrEqualTo(0)) {
          return a.dividedToIntegerBy(b);
        } else {
          return a.dividedToIntegerBy(b.negated()).negated();
        }
      } else {
        if (b.isGreaterThanOrEqualTo(0)) {
          return a.negated().minus(1).dividedToIntegerBy(b).negated().minus(1);
        } else {
          return a.negated().minus(1).dividedToIntegerBy(b.negated()).plus(1);
        }
      }
    };
    $module.EuclideanModuloNumber = function(a, b) {
      let bp = Math.abs(b);
      if (0 <= a) {
        return a % bp;
      } else {
        let c = -a % bp;
        return c === 0 ? c : bp - c;
      }
    };
    $module.ShiftLeft = function(b, n) {
      return b.multipliedBy(new BigNumber(2).exponentiatedBy(n));
    };
    $module.ShiftRight = function(b, n) {
      return b.dividedToIntegerBy(new BigNumber(2).exponentiatedBy(n));
    };
    $module.RotateLeft = function(b, n, w) {
      let x = _dafny.ShiftLeft(b, n).mod(new BigNumber(2).exponentiatedBy(w));
      let y = _dafny.ShiftRight(b, w - n);
      return x.plus(y);
    };
    $module.RotateRight = function(b, n, w) {
      let x = _dafny.ShiftRight(b, n);
      let y = _dafny.ShiftLeft(b, w - n).mod(new BigNumber(2).exponentiatedBy(w));
      return x.plus(y);
    };
    $module.BitwiseAnd = function(a, b) {
      let r = _dafny.ZERO;
      const m = _dafny.NUMBER_LIMIT;
      let h = _dafny.ONE;
      while (!a.isZero() && !b.isZero()) {
        let a0 = a.mod(m);
        let b0 = b.mod(m);
        r = r.plus(h.multipliedBy(a0 & b0));
        a = a.dividedToIntegerBy(m);
        b = b.dividedToIntegerBy(m);
        h = h.multipliedBy(m);
      }
      return r;
    };
    $module.BitwiseOr = function(a, b) {
      let r = _dafny.ZERO;
      const m = _dafny.NUMBER_LIMIT;
      let h = _dafny.ONE;
      while (!a.isZero() && !b.isZero()) {
        let a0 = a.mod(m);
        let b0 = b.mod(m);
        r = r.plus(h.multipliedBy(a0 | b0));
        a = a.dividedToIntegerBy(m);
        b = b.dividedToIntegerBy(m);
        h = h.multipliedBy(m);
      }
      r = r.plus(h.multipliedBy(a | b));
      return r;
    };
    $module.BitwiseXor = function(a, b) {
      let r = _dafny.ZERO;
      const m = _dafny.NUMBER_LIMIT;
      let h = _dafny.ONE;
      while (!a.isZero() && !b.isZero()) {
        let a0 = a.mod(m);
        let b0 = b.mod(m);
        r = r.plus(h.multipliedBy(a0 ^ b0));
        a = a.dividedToIntegerBy(m);
        b = b.dividedToIntegerBy(m);
        h = h.multipliedBy(m);
      }
      r = r.plus(h.multipliedBy(a | b));
      return r;
    };
    $module.BitwiseNot = function(a, bits) {
      let r = _dafny.ZERO;
      let h = _dafny.ONE;
      for (let i = 0;i < bits; i++) {
        let bit = a.mod(2);
        if (bit.isZero()) {
          r = r.plus(h);
        }
        a = a.dividedToIntegerBy(2);
        h = h.multipliedBy(2);
      }
      return r;
    };
    $module.Quantifier = function(vals, frall, pred) {
      for (let u of vals) {
        if (pred(u) !== frall) {
          return !frall;
        }
      }
      return frall;
    };
    $module.PlusChar = function(a, b) {
      return String.fromCharCode(a.charCodeAt(0) + b.charCodeAt(0));
    };
    $module.UnicodePlusChar = function(a, b) {
      return new _dafny.CodePoint(a.value + b.value);
    };
    $module.MinusChar = function(a, b) {
      return String.fromCharCode(a.charCodeAt(0) - b.charCodeAt(0));
    };
    $module.UnicodeMinusChar = function(a, b) {
      return new _dafny.CodePoint(a.value - b.value);
    };
    $module.AllBooleans = function* () {
      yield false;
      yield true;
    };
    $module.AllChars = function* () {
      for (let i = 0;i < 65536; i++) {
        yield String.fromCharCode(i);
      }
    };
    $module.AllUnicodeChars = function* () {
      for (let i = 0;i < 55296; i++) {
        yield new _dafny.CodePoint(i);
      }
      for (let i = 917504;i < 1114112; i++) {
        yield new _dafny.CodePoint(i);
      }
    };
    $module.AllIntegers = function* () {
      yield _dafny.ZERO;
      for (let j = _dafny.ONE;; j = j.plus(1)) {
        yield j;
        yield j.negated();
      }
    };
    $module.IntegerRange = function* (lo, hi) {
      if (lo === null) {
        while (true) {
          hi = hi.minus(1);
          yield hi;
        }
      } else if (hi === null) {
        while (true) {
          yield lo;
          lo = lo.plus(1);
        }
      } else {
        while (lo.isLessThan(hi)) {
          yield lo;
          lo = lo.plus(1);
        }
      }
    };
    $module.SingleValue = function* (v) {
      yield v;
    };
    $module.HaltException = class HaltException extends Error {
      constructor(message) {
        super(message);
      }
    };
    $module.HandleHaltExceptions = function(f) {
      try {
        f();
      } catch (e) {
        if (e instanceof _dafny.HaltException) {
          process.stdout.write("[Program halted] " + e.message + `
`);
          process.exitCode = 1;
        } else {
          throw e;
        }
      }
    };
    $module.FromMainArguments = function(args) {
      var a = [...args];
      a.splice(0, 2, args[0] + " " + args[1]);
      return a;
    };
    $module.UnicodeFromMainArguments = function(args) {
      return $module.FromMainArguments(args).map(_dafny.Seq.UnicodeFromString);
    };
    return $module;
    function buildArray(initValue, ...dims) {
      if (dims.length === 0) {
        return initValue;
      } else {
        let a = Array(dims[0].toNumber());
        let b = Array.from(a, (x) => buildArray(initValue, ...dims.slice(1)));
        return b;
      }
    }
    function arrayElementsToString(a) {
      let s = "";
      let sep = "";
      for (let x of a) {
        s += sep + _dafny.toString(x);
        sep = ", ";
      }
      return s;
    }
    function BigNumberGcd(a, b) {
      while (true) {
        if (a.isZero()) {
          return b;
        } else if (b.isZero()) {
          return a;
        }
        if (a.isLessThan(b)) {
          b = b.modulo(a);
        } else {
          a = a.modulo(b);
        }
      }
    }
  }();
  var _System = function() {
    let $module = {};
    $module.nat = class nat {
      constructor() {}
      static get Default() {
        return _dafny.ZERO;
      }
      static _Is(__source) {
        let _0_x = __source;
        return _dafny.ZERO.isLessThanOrEqualTo(_0_x);
      }
    };
    return $module;
  }();
  var FarolPipeline = function() {
    let $module = {};
    $module.__default = class __default {
      constructor() {
        this._tname = "FarolPipeline._default";
      }
      _parentTraits() {
        return [];
      }
      static WellFormed(g) {
        return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), true, function(_forall_var_0) {
          let _0_i = _forall_var_0;
          return _dafny.Quantifier(g[_0_i].dtor_after.UniqueElements, true, function(_forall_var_1) {
            let _1_q = _forall_var_1;
            return !(_dafny.ZERO.isLessThanOrEqualTo(_0_i) && _0_i.isLessThan(new BigNumber(g.length)) && _dafny.Seq.contains(g[_0_i].dtor_after, _1_q)) || _1_q.isLessThan(new BigNumber(g.length));
          });
        });
      }
      static Done(s) {
        return s.is_Passed || s.is_Failed;
      }
      static Started(s) {
        return s.is_Running || FarolPipeline.__default.Done(s);
      }
      static Finished(s) {
        return FarolPipeline.__default.Done(s) || s.is_Skipped;
      }
      static Children(g, i) {
        return function() {
          let _coll0 = new _dafny.Set;
          for (const _compr_0 of _dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length))) {
            let _0_j = _compr_0;
            if (_dafny.ZERO.isLessThanOrEqualTo(_0_j) && _0_j.isLessThan(new BigNumber(g.length)) && _dafny.Seq.contains(g[_0_j].dtor_after, i)) {
              _coll0.add(_0_j);
            }
          }
          return _coll0;
        }();
      }
      static AllNodes(g) {
        return function() {
          let _coll0 = new _dafny.Set;
          for (const _compr_0 of _dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length))) {
            let _0_j = _compr_0;
            if (_dafny.ZERO.isLessThanOrEqualTo(_0_j) && _0_j.isLessThan(new BigNumber(g.length))) {
              _coll0.add(_0_j);
            }
          }
          return _coll0;
        }();
      }
      static DepsScheduled(g, i, order) {
        return _dafny.Quantifier(g[i].dtor_after.UniqueElements, true, function(_forall_var_0) {
          let _0_q = _forall_var_0;
          return !_dafny.Seq.contains(g[i].dtor_after, _0_q) || _dafny.Seq.contains(order, _0_q);
        });
      }
      static Schedule(g) {
        let plan = FarolPipeline.Plan.Default();
        let _0_order;
        _0_order = _dafny.Seq.of();
        let _1_remaining;
        _1_remaining = FarolPipeline.__default.AllNodes(g);
        while (!_1_remaining.equals(_dafny.Set.fromElements())) {
          if (_dafny.Quantifier(_1_remaining.Elements, false, function(_exists_var_0) {
            let _2_eg__di = _exists_var_0;
            if (_System.nat._Is(_2_eg__di)) {
              return _1_remaining.contains(_2_eg__di) && FarolPipeline.__default.DepsScheduled(g, _2_eg__di, _0_order);
            } else {
              return false;
            }
          })) {
            let _3_i;
            L_ASSIGN_SUCH_THAT_0: {
              for (const _assign_such_that_0 of _1_remaining.Elements) {
                _3_i = _assign_such_that_0;
                if (_System.nat._Is(_3_i)) {
                  if (_1_remaining.contains(_3_i) && FarolPipeline.__default.DepsScheduled(g, _3_i, _0_order)) {
                    break L_ASSIGN_SUCH_THAT_0;
                  }
                }
              }
              throw new Error("assign-such-that search produced no value");
            }
            _0_order = _dafny.Seq.Concat(_0_order, _dafny.Seq.of(_3_i));
            _1_remaining = _1_remaining.Difference(_dafny.Set.fromElements(_3_i));
          } else {
            plan = FarolPipeline.Plan.create_Cycle(_1_remaining);
            return plan;
          }
        }
        plan = FarolPipeline.Plan.create_Ok(_0_order);
        return plan;
        return plan;
      }
      static Init(g) {
        return FarolPipeline.Run.create_Run(_dafny.Seq.Create(new BigNumber(g.length), function(_0___v0) {
          return FarolPipeline.Status.create_Waiting();
        }), false);
      }
      static Ready(g, r, i) {
        return i.isLessThan(new BigNumber(g.length)) && new BigNumber(r.dtor_status.length).isEqualTo(new BigNumber(g.length)) && r.dtor_status[i].is_Waiting && _dafny.Quantifier(g[i].dtor_after.UniqueElements, true, function(_forall_var_0) {
          let _0_q = _forall_var_0;
          return !_dafny.Seq.contains(g[i].dtor_after, _0_q) || _0_q.isLessThan(new BigNumber(g.length)) && FarolPipeline.__default.Finished(r.dtor_status[_0_q]);
        });
      }
      static ReadySteps(g, r) {
        return function() {
          let _coll0 = new _dafny.Set;
          for (const _compr_0 of _dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length))) {
            let _0_i = _compr_0;
            if (_dafny.ZERO.isLessThanOrEqualTo(_0_i) && _0_i.isLessThan(new BigNumber(g.length)) && FarolPipeline.__default.Ready(g, r, _0_i)) {
              _coll0.add(_0_i);
            }
          }
          return _coll0;
        }();
      }
      static CanStart(g, r, i) {
        return !r.dtor_cancelled && FarolPipeline.__default.Ready(g, r, i);
      }
      static CanFinish(g, r, i) {
        return i.isLessThan(new BigNumber(g.length)) && new BigNumber(r.dtor_status.length).isEqualTo(new BigNumber(g.length)) && r.dtor_status[i].is_Running;
      }
      static CanCancel(g, r) {
        return !r.dtor_cancelled;
      }
      static Green(g, r) {
        return new BigNumber(r.dtor_status.length).isEqualTo(new BigNumber(g.length)) && !r.dtor_cancelled && _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), true, function(_forall_var_0) {
          let _0_i = _forall_var_0;
          return !(_dafny.ZERO.isLessThanOrEqualTo(_0_i) && _0_i.isLessThan(new BigNumber(g.length))) || !r.dtor_status[_0_i].is_Failed;
        });
      }
      static Settled(g, r) {
        return new BigNumber(r.dtor_status.length).isEqualTo(new BigNumber(g.length)) && _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), true, function(_forall_var_0) {
          let _0_i = _forall_var_0;
          return !(_dafny.ZERO.isLessThanOrEqualTo(_0_i) && _0_i.isLessThan(new BigNumber(g.length))) || !r.dtor_status[_0_i].is_Running;
        }) && _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), true, function(_forall_var_1) {
          let _1_i = _forall_var_1;
          return !(_dafny.ZERO.isLessThanOrEqualTo(_1_i) && _1_i.isLessThan(new BigNumber(g.length))) || !FarolPipeline.__default.Ready(g, r, _1_i);
        });
      }
      static AllPassed(g, r) {
        return new BigNumber(r.dtor_status.length).isEqualTo(new BigNumber(g.length)) && _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), true, function(_forall_var_0) {
          let _0_i = _forall_var_0;
          return !(_dafny.ZERO.isLessThanOrEqualTo(_0_i) && _0_i.isLessThan(new BigNumber(g.length))) || r.dtor_status[_0_i].is_Passed;
        });
      }
      static Start(g, r, i) {
        let r_k = FarolPipeline.Run.Default();
        let _0_dt__update__tmp_h1 = r;
        let _1_dt__update_hstatus_h1 = _dafny.Seq.update(r.dtor_status, i, FarolPipeline.Status.create_Running());
        r_k = FarolPipeline.Run.create_Run(_1_dt__update_hstatus_h1, _0_dt__update__tmp_h1.dtor_cancelled);
        return r_k;
      }
      static Finish(g, r, i, ok) {
        let r_k = FarolPipeline.Run.Default();
        if (r.dtor_cancelled) {
          let _0_dt__update__tmp_h0 = r;
          let _1_dt__update_hstatus_h0 = _dafny.Seq.update(r.dtor_status, i, FarolPipeline.Status.create_Skipped());
          r_k = FarolPipeline.Run.create_Run(_1_dt__update_hstatus_h0, _0_dt__update__tmp_h0.dtor_cancelled);
        } else if (ok) {
          let _2_dt__update__tmp_h1 = r;
          let _3_dt__update_hstatus_h1 = _dafny.Seq.update(r.dtor_status, i, FarolPipeline.Status.create_Passed());
          r_k = FarolPipeline.Run.create_Run(_3_dt__update_hstatus_h1, _2_dt__update__tmp_h1.dtor_cancelled);
        } else if (!g[i].dtor_gate) {
          let _4_dt__update__tmp_h2 = r;
          let _5_dt__update_hstatus_h2 = _dafny.Seq.update(r.dtor_status, i, FarolPipeline.Status.create_Failed());
          r_k = FarolPipeline.Run.create_Run(_5_dt__update_hstatus_h2, _4_dt__update__tmp_h2.dtor_cancelled);
        } else {
          let _6_cone;
          let _out0;
          _out0 = FarolPipeline.__default.Cone(g, i);
          _6_cone = _out0;
          let _7_st;
          _7_st = _dafny.Seq.Create(new BigNumber(g.length), ((_8_i, _9_cone, _10_r, _11_g) => function(_12_j) {
            return _12_j.isEqualTo(_8_i) ? FarolPipeline.Status.create_Failed() : _9_cone.contains(_12_j) && _10_r.dtor_status[_12_j].is_Waiting ? FarolPipeline.Status.create_Skipped() : _10_r.dtor_status[_12_j];
          })(i, _6_cone, r, g));
          let _13_dt__update__tmp_h3 = r;
          let _14_dt__update_hstatus_h3 = _7_st;
          r_k = FarolPipeline.Run.create_Run(_14_dt__update_hstatus_h3, _13_dt__update__tmp_h3.dtor_cancelled);
        }
        return r_k;
      }
      static Cancel(g, r) {
        let r_k = FarolPipeline.Run.Default();
        let _0_st;
        _0_st = _dafny.Seq.Create(new BigNumber(g.length), ((_1_r, _2_g) => function(_3_j) {
          return _1_r.dtor_status[_3_j].is_Waiting ? FarolPipeline.Status.create_Skipped() : _1_r.dtor_status[_3_j];
        })(r, g));
        r_k = FarolPipeline.Run.create_Run(_0_st, true);
        return r_k;
      }
      static Cone(g, i) {
        let cone = _dafny.Set.Empty;
        cone = FarolPipeline.__default.Children(g, i);
        let _0_todo;
        _0_todo = cone;
        while (!_0_todo.equals(_dafny.Set.fromElements())) {
          let _1_j;
          L_ASSIGN_SUCH_THAT_0: {
            for (const _assign_such_that_0 of _0_todo.Elements) {
              _1_j = _assign_such_that_0;
              if (_System.nat._Is(_1_j)) {
                if (_0_todo.contains(_1_j)) {
                  break L_ASSIGN_SUCH_THAT_0;
                }
              }
            }
            throw new Error("assign-such-that search produced no value");
          }
          let _2_added;
          _2_added = FarolPipeline.__default.Children(g, _1_j).Difference(cone);
          cone = cone.Union(_2_added);
          _0_todo = _0_todo.Difference(_dafny.Set.fromElements(_1_j)).Union(_2_added);
        }
        return cone;
      }
      static Rank(s) {
        let _source0 = s;
        {
          if (_source0.is_Waiting) {
            return new BigNumber(2);
          }
        }
        {
          if (_source0.is_Running) {
            return _dafny.ONE;
          }
        }
        {
          return _dafny.ZERO;
        }
      }
      static SumRanks(st) {
        let _0___accumulator = _dafny.ZERO;
        TAIL_CALL_START:
          while (true) {
            if (new BigNumber(st.length).isEqualTo(_dafny.ZERO)) {
              return _dafny.ZERO.plus(_0___accumulator);
            } else {
              _0___accumulator = FarolPipeline.__default.Rank(st[new BigNumber(st.length).minus(_dafny.ONE)]).plus(_0___accumulator);
              let _in0 = st.slice(0, new BigNumber(st.length).minus(_dafny.ONE));
              st = _in0;
              continue TAIL_CALL_START;
            }
          }
      }
      static Measure(g, r) {
        return FarolPipeline.__default.SumRanks(r.dtor_status).plus(r.dtor_cancelled ? _dafny.ZERO : _dafny.ONE);
      }
      static RunAll(g, order, outcome) {
        let r = FarolPipeline.Run.Default();
        r = FarolPipeline.__default.Init(g);
        while (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(g.length)), false, function(_exists_var_0) {
          let _1_j = _exists_var_0;
          return _dafny.ZERO.isLessThanOrEqualTo(_1_j) && _1_j.isLessThan(new BigNumber(g.length)) && r.dtor_status[_1_j].is_Waiting;
        })) {
          let _0_i;
          L_ASSIGN_SUCH_THAT_0: {
            for (const _assign_such_that_0 of FarolPipeline.__default.ReadySteps(g, r).Elements) {
              _0_i = _assign_such_that_0;
              if (_System.nat._Is(_0_i)) {
                if (FarolPipeline.__default.ReadySteps(g, r).contains(_0_i)) {
                  break L_ASSIGN_SUCH_THAT_0;
                }
              }
            }
            throw new Error("assign-such-that search produced no value");
          }
          let _out0;
          _out0 = FarolPipeline.__default.Start(g, r, _0_i);
          r = _out0;
          let _out1;
          _out1 = FarolPipeline.__default.Finish(g, r, _0_i, outcome(_0_i));
          r = _out1;
        }
        return r;
      }
    };
    $module.Node = class Node {
      constructor(tag) {
        this.$tag = tag;
      }
      static create_Node(after, gate) {
        let $dt = new Node(0);
        $dt.after = after;
        $dt.gate = gate;
        return $dt;
      }
      get is_Node() {
        return this.$tag === 0;
      }
      get dtor_after() {
        return this.after;
      }
      get dtor_gate() {
        return this.gate;
      }
      toString() {
        if (this.$tag === 0) {
          return "FarolPipeline.Node.Node" + "(" + _dafny.toString(this.after) + ", " + _dafny.toString(this.gate) + ")";
        } else {
          return "<unexpected>";
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.$tag === 0) {
          return other.$tag === 0 && _dafny.areEqual(this.after, other.after) && this.gate === other.gate;
        } else {
          return false;
        }
      }
      static Default() {
        return FarolPipeline.Node.create_Node(_dafny.Seq.of(), false);
      }
      static Rtd() {
        return class {
          static get Default() {
            return Node.Default();
          }
        };
      }
    };
    $module.Status = class Status {
      constructor(tag) {
        this.$tag = tag;
      }
      static create_Waiting() {
        let $dt = new Status(0);
        return $dt;
      }
      static create_Running() {
        let $dt = new Status(1);
        return $dt;
      }
      static create_Passed() {
        let $dt = new Status(2);
        return $dt;
      }
      static create_Failed() {
        let $dt = new Status(3);
        return $dt;
      }
      static create_Skipped() {
        let $dt = new Status(4);
        return $dt;
      }
      get is_Waiting() {
        return this.$tag === 0;
      }
      get is_Running() {
        return this.$tag === 1;
      }
      get is_Passed() {
        return this.$tag === 2;
      }
      get is_Failed() {
        return this.$tag === 3;
      }
      get is_Skipped() {
        return this.$tag === 4;
      }
      static get AllSingletonConstructors() {
        return this.AllSingletonConstructors_();
      }
      static *AllSingletonConstructors_() {
        yield Status.create_Waiting();
        yield Status.create_Running();
        yield Status.create_Passed();
        yield Status.create_Failed();
        yield Status.create_Skipped();
      }
      toString() {
        if (this.$tag === 0) {
          return "FarolPipeline.Status.Waiting";
        } else if (this.$tag === 1) {
          return "FarolPipeline.Status.Running";
        } else if (this.$tag === 2) {
          return "FarolPipeline.Status.Passed";
        } else if (this.$tag === 3) {
          return "FarolPipeline.Status.Failed";
        } else if (this.$tag === 4) {
          return "FarolPipeline.Status.Skipped";
        } else {
          return "<unexpected>";
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.$tag === 0) {
          return other.$tag === 0;
        } else if (this.$tag === 1) {
          return other.$tag === 1;
        } else if (this.$tag === 2) {
          return other.$tag === 2;
        } else if (this.$tag === 3) {
          return other.$tag === 3;
        } else if (this.$tag === 4) {
          return other.$tag === 4;
        } else {
          return false;
        }
      }
      static Default() {
        return FarolPipeline.Status.create_Waiting();
      }
      static Rtd() {
        return class {
          static get Default() {
            return Status.Default();
          }
        };
      }
    };
    $module.Run = class Run {
      constructor(tag) {
        this.$tag = tag;
      }
      static create_Run(status, cancelled) {
        let $dt = new Run(0);
        $dt.status = status;
        $dt.cancelled = cancelled;
        return $dt;
      }
      get is_Run() {
        return this.$tag === 0;
      }
      get dtor_status() {
        return this.status;
      }
      get dtor_cancelled() {
        return this.cancelled;
      }
      toString() {
        if (this.$tag === 0) {
          return "FarolPipeline.Run.Run" + "(" + _dafny.toString(this.status) + ", " + _dafny.toString(this.cancelled) + ")";
        } else {
          return "<unexpected>";
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.$tag === 0) {
          return other.$tag === 0 && _dafny.areEqual(this.status, other.status) && this.cancelled === other.cancelled;
        } else {
          return false;
        }
      }
      static Default() {
        return FarolPipeline.Run.create_Run(_dafny.Seq.of(), false);
      }
      static Rtd() {
        return class {
          static get Default() {
            return Run.Default();
          }
        };
      }
    };
    $module.Plan = class Plan {
      constructor(tag) {
        this.$tag = tag;
      }
      static create_Ok(order) {
        let $dt = new Plan(0);
        $dt.order = order;
        return $dt;
      }
      static create_Cycle(stuck) {
        let $dt = new Plan(1);
        $dt.stuck = stuck;
        return $dt;
      }
      get is_Ok() {
        return this.$tag === 0;
      }
      get is_Cycle() {
        return this.$tag === 1;
      }
      get dtor_order() {
        return this.order;
      }
      get dtor_stuck() {
        return this.stuck;
      }
      toString() {
        if (this.$tag === 0) {
          return "FarolPipeline.Plan.Ok" + "(" + _dafny.toString(this.order) + ")";
        } else if (this.$tag === 1) {
          return "FarolPipeline.Plan.Cycle" + "(" + _dafny.toString(this.stuck) + ")";
        } else {
          return "<unexpected>";
        }
      }
      equals(other) {
        if (this === other) {
          return true;
        } else if (this.$tag === 0) {
          return other.$tag === 0 && _dafny.areEqual(this.order, other.order);
        } else if (this.$tag === 1) {
          return other.$tag === 1 && _dafny.areEqual(this.stuck, other.stuck);
        } else {
          return false;
        }
      }
      static Default() {
        return FarolPipeline.Plan.create_Ok(_dafny.Seq.of());
      }
      static Rtd() {
        return class {
          static get Default() {
            return Plan.Default();
          }
        };
      }
    };
    return $module;
  }();
  var _module = function() {
    let $module = {};
    return $module;
  }();
  module.exports = { FarolPipeline, _dafny, BigNumber };
});
export default require_entry();
