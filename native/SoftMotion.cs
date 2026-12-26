using System;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace TokenPetApp
{
    public partial class PetWindow
    {
        private SoftMotion _soft;
        private sealed class SoftMotion
        {
            // 输入和输出均为预乘透明度。每一帧从静态原画采样，避免累积模糊。
            const int W=512;
            readonly int[] body=new int[W*W], tail=new int[W*W], pixels=new int[W*W];
            readonly WriteableBitmap frame=new WriteableBitmap(W,W,96,96,PixelFormats.Pbgra32,null);
            readonly double[] weight=new double[65*40];
            readonly double[] dx=new double[65*40], dy=new double[65*40];
            readonly Spring crown=new Spring(), cheek=new Spring(), bounce=new Spring();
            readonly Spring knot=new Spring(), hem=new Spring(), fringe=new Spring(), drop=new Spring();
            double px,py,roll,vx,vy,omega;
            bool ready;

            sealed class Spring
            {
                public double x,v;
                public double Step(double goal,double freq,double damping,double dt)
                {
                    for(int j=0;j<4;j++) {
                        v+=((goal-x)*freq*freq-2*damping*freq*v)*dt*.25;
                        x+=v*dt*.25;
                    }
                    return x;
                }
            }

            public SoftMotion(BitmapSource source)
            {
                var img=new FormatConvertedBitmap(source,PixelFormats.Pbgra32,null,0);
                img.CopyPixels(body,W*4,0);
                // 抬臂后会露出原画肩部的直切边，沿围巾外缘收掉多余底色。
                for(int y=324;y<353;y++)
                for(int x=100;x<415;x++) {
                    int i=y*W+x;
                    if ((x<145+.88*(y-324) || x>374-1.02*(y-324)) &&
                        ((body[i]>>8)&255)-((body[i]>>16)&255)<4) body[i]=0;
                }
                // 围巾根部与领口重叠。用另一侧的身体绒面填补下摆后方。
                for(int y=333;y<=420;y++)
                for(int x=295;x<=367;x++) {
                    if(y<346-(x-298)*.25 || x<296+(y-345)*.098 || x>347+(y-340)*.27) continue;
                    int i=y*W+x, c=body[i], r=(c>>16)&255,g=(c>>8)&255;
                    if(y>394 && g<=r+3 && r<96) continue;
                    if(y<354 && g<=r+2) continue;
                    tail[i]=c;
                    if(y>=349-(x-298)*.24) body[i]=body[y*W+512-x];
                }
                Array.Copy(body,pixels,body.Length);
                // 面部内圈和领口的权重为零，外圈渐增到毛尖。
                for(int j=0;j<40;j++)
                for(int i=0;i<=64;i++) {
                    double a=(i*8-256)/159.0,b=(j*8-202)/125.0;
                    weight[j*65+i]=Smoothstep(.91,1.45,Math.Sqrt(a*a+b*b))*(1-Smoothstep(263,312,j*8));
                }
            }

            static int Mix(int a,int b,int u)
            {
                unchecked {
                    int lo=((a&0xff00ff)*(256-u)+(b&0xff00ff)*u)>>8;
                    int hi=(((a>>8)&0xff00ff)*(256-u)+((b>>8)&0xff00ff)*u);
                    return (lo&0xff00ff)|(hi&unchecked((int)0xff00ff00));
                }
            }
            static int Sample(int[] image,int x,int y)
            {
                if((uint)x>=511*256 || (uint)y>=511*256) return 0;
                int i=(y>>8)*W+(x>>8), f=x&255;
                return Mix(Mix(image[i],image[i+1],f),Mix(image[i+W],image[i+W+1],f),y&255);
            }

            public BitmapSource Draw(double t,double dt,double x,double y,double angle,double tug,double touch)
            {
                dt=Clamp(dt,.006,.05);
                if(!ready){px=x;py=y;roll=angle;ready=true;}
                // 以画布宽度为单位测量速度。滤除停靠、跨屏时的突跳。
                double nextX=Clamp((x-px)/dt,-5,5), nextY=Clamp((y-py)/dt,-5,5);
                double nextW=Clamp((angle-roll)/dt,-170,170);
                px=x;py=y;roll=angle;
                double blend=1-Math.Exp(-dt*15);
                double ax=(nextX-vx)*blend/dt, ay=(nextY-vy)*blend/dt, aw=(nextW-omega)*blend/dt;
                vx+=ax*dt; vy+=ay*dt; omega+=aw*dt;
                double breeze=Math.Sin(2.15*t)+.46*Math.Sin(3.52*t+.9);
                double top=crown.Step(Clamp(-ax*.76-aw*.013-omega*.088+3.3*breeze+touch*4*Math.Sin(7*t),-22,22),19,.49,dt);
                double sides=cheek.Step(Clamp(-ax*.65-aw*.005+2.3*Math.Sin(2.53*t+.8),-16,16),15,.55,dt);
                double bob=bounce.Step(Clamp(-ay*.92+.85*breeze+touch*5,-15,16),20,.46,dt);
                double fall=drop.Step(Clamp(-ay*.54,-11,9),17,.47,dt);
                double bend=knot.Step(Clamp(angle*1.18-ax*.93+aw*.014+omega*.09+.34*ay+3.1*breeze+tug,-30,34),16,.57,dt);
                double end=hem.Step(Clamp(bend*1.42-ax*.24+.24*ay+2.4*Math.Sin(t*2.15-.6),-40,48),11,.48,dt);
                double loose=fringe.Step(end,17,.47,dt);
                for(int j=0;j<40;j++)
                for(int i=0;i<=64;i++){
                    int index=j*65+i;
                    double w=weight[index], a=Smoothstep(8,22,j), side=(i-32)/32.0;
                    dx[index]=w*(Lerp(top,sides,a)+side*(bob*.62+1.65*Math.Sin(3*t+side*2)));
                    dy[index]=w*(bob*(1-.3*a)+side*(top-sides)*.4+1.5*Math.Sin(3.1*t+side*3));
                }
                // 每八像素插值一次位移场，五官所在的静止区域直接复用。
                for(int row=0;row<312;row++){
                    double fy=(row&7)*.125;
                    for(int col=0;col<512;col+=8){
                        int n=(row>>3)*65+(col>>3);
                        if(weight[n]+weight[n+1]+weight[n+65]+weight[n+66]==0)continue;
                        double u=Lerp(dx[n],dx[n+65],fy),v=Lerp(dy[n],dy[n+65],fy);
                        double du=(Lerp(dx[n+1],dx[n+66],fy)-u)*.125,dv=(Lerp(dy[n+1],dy[n+66],fy)-v)*.125;
                        for(int z=0;z<8;z++,u+=du,v+=dv)
                            pixels[row*W+col+z]=Sample(body,(int)((col+z-u)*256),(int)((row-v)*256));
                    }
                }
                for(int row=322;row<434;row++){
                    double f=Clamp((row-340)/76.0,0,1), k=f*f;
                    double fringeW=Smoothstep(392,418,row);
                    double shift=bend*(f-k)+end*k+fringeW*Clamp(loose-end,-9,9);
                    double rise=(shift*shift+2*shift*13*f)/(158*Math.Max(.12,f))-fall*f;
                    for(int col=226;col<444;col++){
                        int i=row*W+col;
                        double wave=fringeW*Math.Sin((col-shift)*.25+t*6)*Math.Min(2,Math.Abs(loose-end)*.21+.45);
                        int c=Sample(tail,(int)((col-shift-wave)*256),(int)((row+rise)*256));
                        int alpha=(int)((uint)c>>24);
                        pixels[i]=alpha==0?body[i]:alpha==255?c:unchecked(c+Mix(body[i],0,alpha));
                    }
                }
                frame.WritePixels(new Int32Rect(0,0,W,W),pixels,W*4,0);
                return frame;
            }
        }
    }
}
