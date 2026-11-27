// Filter maths, ported 1:1 from the web tool (app.js: coeffs, firstOrder, butterQs, firstOrderShelf,
// sectionSpecs, bellSections, filterSections) so the plugin runs exactly the filters the tool shows and exports.
#pragma once
#include <algorithm>
#include <cmath>
#include <complex>
#include <string>
#include <vector>

namespace peq
{
constexpr double PI = 3.14159265358979323846, SQRT1_2 = 0.70710678118654752440;

enum Type { PK, LS, HS, HP, LP, NO, BP, NUM_TYPES };
enum Place { ST, PL, PR, PM, PS, NUM_PLACES };   // Stereo, Left, Right, Mid, Side

struct Coef { double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0; };

struct Band
{
    int type = PK;
    double f = 1000, g = 0, q = 1;
    int slope = 12;
    int place = ST;
    bool on = true;
};

inline bool hasGain (int t) { return t == PK || t == LS || t == HS; }

inline int typeFromString (const std::string& s)
{
    static const char* names[] = { "PK", "LS", "HS", "HP", "LP", "NO", "BP" };
    for (int i = 0; i < NUM_TYPES; ++i) if (s == names[i]) return i;
    return -1;
}
inline int placeFromString (const std::string& s)
{
    if (s == "L") return PL;
    if (s == "R") return PR;
    if (s == "M") return PM;
    if (s == "S") return PS;
    return ST;
}

inline double clampd (double v, double lo, double hi) { return std::min (hi, std::max (lo, v)); }

inline const std::vector<int>& slopesFor (int t)
{
    static const std::vector<int> all { 12, 18, 24, 30, 36, 48, 72, 96 };
    static const std::vector<int> even { 12, 24, 36, 48, 72, 96 };
    return (t == PK || t == NO || t == BP) ? even : all;
}
inline int slopeOf (const Band& b)
{
    const auto& s = slopesFor (b.type);
    return std::find (s.begin(), s.end(), b.slope) != s.end() ? b.slope : 12;
}

// RBJ cookbook biquad, normalised (a0 = 1)
inline Coef coeffs (int type, double f, double g, double q, double fs)
{
    f = clampd (f, 1, fs * 0.4999);
    const double w0 = 2 * PI * f / fs, cw = std::cos (w0), sw = std::sin (w0);
    const double alpha = sw / (2 * q), A = std::pow (10.0, g / 40);
    double b0, b1, b2, a0, a1, a2;
    switch (type)
    {
        case PK: b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
        case LS: {
            const double sa = 2 * std::sqrt (A) * alpha;
            b0 = A * ((A + 1) - (A - 1) * cw + sa); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sa);
            a0 = (A + 1) + (A - 1) * cw + sa; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sa; break;
        }
        case HS: {
            const double sa = 2 * std::sqrt (A) * alpha;
            b0 = A * ((A + 1) + (A - 1) * cw + sa); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sa);
            a0 = (A + 1) - (A - 1) * cw + sa; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sa; break;
        }
        case LP: b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case HP: b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case NO: b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case BP: b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        default: return {};
    }
    return { b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0 };
}

inline Coef firstOrder (int type, double f, double fs)
{
    const double K = std::tan (PI * clampd (f, 1, fs * 0.4999) / fs), a1 = (K - 1) / (K + 1);
    if (type == LP) return { K / (K + 1), K / (K + 1), 0, a1, 0 };
    return { 1 / (K + 1), -1 / (K + 1), 0, a1, 0 };
}

inline std::vector<double> butterQs (int n)
{
    std::vector<double> qs;
    const int pairs = n / 2;
    for (int k = 1; k <= pairs; ++k)
    {
        const double th = (n % 2) ? (k * PI) / n : ((2 * k - 1) * PI) / (2 * n);
        qs.push_back (1 / (2 * std::cos (th)));
    }
    std::sort (qs.begin(), qs.end());
    return qs;
}

inline Coef firstOrderShelf (int type, double f, double g, double fs)
{
    const double K = std::tan (PI * clampd (f, 1, fs * 0.4999) / fs), A = std::pow (10.0, g / 20), r = std::sqrt (A);
    double b0, b1, a0, a1;
    if (type == LS) { b0 = 1 + r * K; b1 = -1 + r * K; a0 = 1 + K / r; a1 = -1 + K / r; }
    else            { b0 = A + r * K; b1 = -A + r * K; a0 = 1 + r * K; a1 = -1 + r * K; }
    return { b0 / a0, b1 / a0, 0, a1 / a0, 0 };
}

struct Spec { int type; double f, g, q; int order; };

inline std::vector<Spec> sectionSpecs (const Band& fl)
{
    const int slope = slopeOf (fl), t = fl.type;
    const double g = hasGain (t) ? fl.g : 0;
    if (slope == 12) return { { t, fl.f, g, fl.q, 2 } };
    std::vector<Spec> out;
    if (t == HP || t == LP || t == LS || t == HS)
    {
        const int n = slope / 6;
        auto qs = butterQs (n);
        const bool shelf = t == LS || t == HS;
        qs.back() *= fl.q / SQRT1_2;
        for (double q : qs) out.push_back ({ t, fl.f, shelf ? (g * 2) / n : 0, q, 2 });
        if (n % 2) out.push_back ({ t, fl.f, shelf ? g / n : 0, 0, 1 });
        return out;
    }
    const int m = slope / 12;
    const double q = t == NO ? fl.q * std::sqrt (std::pow (2.0, -1.0 / m) / (1 - std::pow (2.0, -1.0 / m)))
                             : fl.q * std::sqrt (std::pow (2.0, 1.0 / m) - 1);
    for (int i = 0; i < m; ++i) out.push_back ({ t, fl.f, 0, q, 2 });
    return out;
}

// higher-order bell (see app.js bellSections)
inline std::vector<Coef> bellSections (const Band& fl, double fs)
{
    using C = std::complex<double>;
    const int n = slopeOf (fl) / 12;
    const double B = fl.q, K = std::tan (PI * clampd (fl.f, 1, fs * 0.4999) / fs);
    auto sqrtc = [] (C a) {
        const double r = std::hypot (a.real(), a.imag());
        const double im = std::sqrt (std::max (0.0, (r - a.real()) / 2));
        return C (std::sqrt (std::max (0.0, (r + a.real()) / 2)), a.imag() < 0 ? -im : im);
    };
    auto quad = [] (double a, double b, double c, std::vector<C>& out) {
        const double dd = b * b - 4 * a * c;
        if (dd >= 0) { const double s = std::sqrt (dd); out.push_back (C ((-b + s) / (2 * a), 0)); out.push_back (C ((-b - s) / (2 * a), 0)); }
        else { const double s = std::sqrt (-dd); out.push_back (C (-b / (2 * a), s / (2 * a))); out.push_back (C (-b / (2 * a), -s / (2 * a))); }
    };
    std::vector<C> zs, ps;
    const double gSec = n == 1 ? 0 : (fl.g * 2) / n;
    if (n >= 2)
        for (double q : butterQs (n))
        {
            const double A = std::pow (10.0, gSec / 40), r = std::sqrt (A) / q;
            quad (1, r, A, zs); quad (A, r, 1, ps);
        }
    if (n % 2)
    {
        const double g1 = n == 1 ? fl.g : fl.g / n, r = std::pow (10.0, g1 / 40);
        zs.push_back (C (-r, 0)); ps.push_back (C (-1 / r, 0));
    }
    auto toZ = [&] (const std::vector<C>& roots) {
        std::vector<C> out;
        for (auto r : roots)
        {
            const C c = r / C (B, 0), h = c * 0.5, disc = sqrtc (h * h - C (1, 0));
            for (C s : { h + disc, h - disc }) { const C sk = s * K; out.push_back ((C (1, 0) + sk) / (C (1, 0) - sk)); }
        }
        return out;
    };
    struct Q2 { double c1, c2, ang; };
    auto pairUp = [] (std::vector<C> left) {
        std::vector<Q2> out;
        while (! left.empty())
        {
            const C a = left.front(); left.erase (left.begin());
            int k = -1;
            for (size_t i = 0; i < left.size(); ++i)
                if (std::abs (left[i].real() - a.real()) < 1e-7 && std::abs (left[i].imag() + a.imag()) < 1e-7) { k = (int) i; break; }
            if (k < 0)
                for (size_t i = 0; i < left.size(); ++i)
                    if (std::abs (left[i].imag()) < 1e-9 && std::abs (a.imag()) < 1e-9) { k = (int) i; break; }
            if (k < 0) k = 0;
            if (left.empty()) { out.push_back ({ -a.real(), 0, std::abs (std::atan2 (a.imag(), a.real())) }); break; }
            const C b = left[(size_t) k]; left.erase (left.begin() + k);
            out.push_back ({ -(a.real() + b.real()), a.real() * b.real() - a.imag() * b.imag(), std::abs (std::atan2 (a.imag(), a.real())) });
        }
        std::stable_sort (out.begin(), out.end(), [] (const Q2& x, const Q2& y) { return x.ang < y.ang; });
        return out;
    };
    const auto Zq = pairUp (toZ (zs)), Pq = pairUp (toZ (ps));
    std::vector<Coef> secs;
    for (size_t i = 0; i < Pq.size(); ++i) secs.push_back ({ 1, Zq[i].c1, Zq[i].c2, Pq[i].c1, Pq[i].c2 });
    double num = 1, den = 1;
    for (auto& s : secs) { num *= s.b0 + s.b1 + s.b2; den *= 1 + s.a1 + s.a2; }
    const double k = std::abs (num) > 1e-300 ? den / num : 1;
    if (! secs.empty()) { secs[0].b0 *= k; secs[0].b1 *= k; secs[0].b2 *= k; }
    return secs;
}

inline std::vector<Coef> filterSections (const Band& fl, double fs)
{
    if (fl.type == PK && slopeOf (fl) > 12) return bellSections (fl, fs);
    std::vector<Coef> out;
    for (const auto& s : sectionSpecs (fl))
        out.push_back (s.order == 1 ? ((s.type == LS || s.type == HS) ? firstOrderShelf (s.type, s.f, s.g, fs) : firstOrder (s.type, s.f, fs))
                                    : coeffs (s.type, s.f, s.g, s.q, fs));
    return out;
}

// magnitude in dB of a section list at frequency hz (tests)
inline double magDb (const std::vector<Coef>& secs, double hz, double fs)
{
    const double w = 2 * PI * hz / fs;
    const std::complex<double> z1 = std::polar (1.0, -w), z2 = z1 * z1;
    double db = 0;
    for (auto& c : secs)
        db += 20 * std::log10 (std::abs ((c.b0 + c.b1 * z1 + c.b2 * z2) / (1.0 + c.a1 * z1 + c.a2 * z2)));
    return db;
}
} // namespace peq
